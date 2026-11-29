// Google Play publishing for the native Android app (apps/android), through the Play Developer API.
//
//   node scripts/play.mjs check                     tracks, bundles and listings (read only)
//   node scripts/play.mjs draft                     upload app-release.aab as an internal-testing DRAFT (no testers)
//   node scripts/play.mjs internal                  release that draft to internal testers
//   node scripts/play.mjs closed                    the completed internal build to the closed (alpha) track
//   node scripts/play.mjs rollout <5|20|50|100>     staged production rollout (inProgress at 5, 20 or 50 percent;
//                                                   100 completes it); the first stage needs a completed internal build
//   node scripts/play.mjs halt                      stop a production rollout in progress (Play "halted")
//
// Add --dry-run to any mode: no credentials are read and nothing reaches Google. The script prints the track update
// it would send, computed from --tracks <file.json> (a saved `tracks.list` answer) or an empty Play account, and
// --version-code <n> (default: app/build.gradle.kts). Tests use it; so can a person before the real thing.
//
// Credentials: MYTAILLOG_PLAY_CREDENTIALS or ~/.config/mytaillog/android/play-service-account.json (never in git).
import assert from 'node:assert/strict'
import { createSign } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const packageName = 'com.mytaillog.app'
/** The staged-rollout steps (owner plan, 2026-11-29): 5 %, 20 %, 50 %, then everyone. */
export const STAGES = [5, 20, 50, 100]

const androidDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const base = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${packageName}/edits`
const keyFile = () => process.env.MYTAILLOG_PLAY_CREDENTIALS || `${homedir()}/.config/mytaillog/android/play-service-account.json`
const bundleFile = resolve(androidDir, 'app/build/outputs/bundle/release/app-release.aab')

const track = (tracks, name) => (tracks.tracks || []).find(t => t.track === name)
const has = (release, versionCode) => (release.versionCodes || []).map(String).includes(String(versionCode))

/** Internal track releases with this build as the one draft (other drafts replaced, completed ones kept). */
export function draftReleases(releases, versionCode) {
  return [...releases.filter(r => r.status !== 'draft'), { status: 'draft', versionCodes: [String(versionCode)] }]
}

/** The internal draft of this build, released to internal testers. */
export function promoteDraft(releases, versionCode) {
  const draft = releases.find(r => r.status === 'draft' && has(r, versionCode))
  if (!draft) throw new Error(`No internal draft for versionCode ${versionCode}`)
  return [{ ...draft, status: 'completed' }]
}

/** This build on another track, once internal testers have it. */
export function promotedRelease(internalReleases, versionCode) {
  if (!internalReleases.some(r => r.status === 'completed' && has(r, versionCode))) {
    throw new Error(`versionCode ${versionCode} must be released internally before promotion`)
  }
  return [{ status: 'completed', versionCodes: [String(versionCode)] }]
}

/**
 * The production releases for a staged rollout step. The first step needs the build completed on internal; later
 * steps continue a rollout of the same build that is inProgress or halted. Play never lowers a fraction, so neither
 * does this. 100 completes the rollout (no userFraction).
 */
export function stagedRelease(tracks, versionCode, percent) {
  if (!STAGES.includes(percent)) throw new Error(`Rollout steps are ${STAGES.join(', ')} percent, not ${percent}`)
  const production = track(tracks, 'production')?.releases || []
  const current = production.find(r => (r.status === 'inProgress' || r.status === 'halted') && has(r, versionCode))
  if (current) {
    const now = Math.round((current.userFraction ?? 0) * 100)
    if (percent < now) throw new Error(`versionCode ${versionCode} is already at ${now}%; Play can't lower a rollout`)
  } else {
    if (production.some(r => r.status === 'completed' && has(r, versionCode))) throw new Error(`versionCode ${versionCode} is already fully rolled out`)
    promotedRelease(track(tracks, 'internal')?.releases || [], versionCode)
  }
  const release = { status: percent === 100 ? 'completed' : 'inProgress', versionCodes: [String(versionCode)] }
  if (percent < 100) release.userFraction = percent / 100
  // The build everyone else is on stays listed while the new one rolls out, so Play keeps serving it.
  const serving = percent < 100 ? production.filter(r => r.status === 'completed' && !has(r, versionCode)) : []
  return [...serving, release]
}

/** The production releases with the rollout in progress halted (its fraction kept, so it can resume from there). */
export function haltRelease(tracks) {
  const production = track(tracks, 'production')?.releases || []
  const rolling = production.find(r => r.status === 'inProgress')
  if (!rolling) throw new Error('No production rollout is in progress')
  return production.map(r => (r === rolling ? { ...r, status: 'halted' } : r))
}

/** The versionCode in app/build.gradle.kts. */
export async function gradleVersionCode() {
  const gradle = await readFile(resolve(androidDir, 'app/build.gradle.kts'), 'utf8')
  const versionCode = gradle.match(/\bversionCode\s*=\s*(\d+)/)?.[1]
  if (!versionCode) throw new Error('Could not find versionCode in app/build.gradle.kts')
  return versionCode
}

/** The track update one mode makes, from the tracks Play reported: { track, releases }. Pure; shared by both runs. */
export function plan(mode, arg, tracks, versionCode) {
  const internal = track(tracks, 'internal')
  switch (mode) {
    case 'internal':
      if (!internal) throw new Error('Play has no internal testing track')
      return { track: 'internal', releases: promoteDraft(internal.releases || [], versionCode) }
    case 'closed':
      return { track: 'alpha', releases: promotedRelease(internal?.releases || [], versionCode) }
    case 'rollout':
      return { track: 'production', releases: stagedRelease(tracks, versionCode, Number(arg)) }
    case 'halt':
      return { track: 'production', releases: haltRelease(tracks) }
    case 'draft':
      return { track: 'internal', releases: draftReleases(internal?.releases || [], versionCode) }
    default:
      throw new Error(`No track update for ${mode}`)
  }
}

function describe(update, versionCode) {
  const r = update.releases.at(-1)
  if (update.track === 'production' && r.status === 'inProgress') return `production: versionCode ${versionCode} inProgress at ${Math.round(r.userFraction * 100)}% of users`
  if (update.track === 'production' && r.status === 'completed') return `production: versionCode ${versionCode} completed for all users`
  if (update.track === 'production') return `production: rollout halted (${update.releases.filter(x => x.status === 'halted').map(x => x.versionCodes.join(', ')).join('; ')})`
  return `${update.track}: versionCode ${versionCode} ${r.status}`
}

function options(argv) {
  const out = { dryRun: false, tracks: null, versionCode: null, args: [] }
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--dry-run') out.dryRun = true
    else if (argv[i] === '--tracks') out.tracks = argv[++i]
    else if (argv[i] === '--version-code') out.versionCode = argv[++i]
    else out.args.push(argv[i])
  }
  return out
}

async function accessToken() {
  const key = JSON.parse(await readFile(keyFile(), 'utf8'))
  assert.equal(key.type, 'service_account')
  assert.ok(key.client_email && key.private_key)
  const now = Math.floor(Date.now() / 1000)
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url')
  const unsigned = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({
    iss: key.client_email, scope: 'https://www.googleapis.com/auth/androidpublisher', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600,
  })}`
  const signer = createSign('RSA-SHA256')
  signer.update(unsigned)
  const assertion = `${unsigned}.${signer.sign(key.private_key).toString('base64url')}`
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
  })
  const result = await response.json()
  if (!response.ok) throw new Error(`Google authentication failed: ${result.error_description || result.error || response.status}`)
  return result.access_token
}

const MODES = ['check', 'draft', 'internal', 'closed', 'rollout', 'halt']

export async function main(argv) {
  const o = options(argv)
  const [mode, arg] = o.args
  if (!MODES.includes(mode)) throw new Error(`Use: node scripts/play.mjs ${MODES.join('|')} [--dry-run]`)
  if (mode === 'rollout' && !STAGES.includes(Number(arg))) throw new Error(`Use: node scripts/play.mjs rollout ${STAGES.join('|')}`)
  const versionCode = o.versionCode || await gradleVersionCode()

  if (o.dryRun) {
    // No credentials, no network: the plan from the tracks given (or none).
    const tracks = o.tracks ? JSON.parse(await readFile(o.tracks, 'utf8')) : { tracks: [] }
    if (mode === 'check') { console.log(`DRY RUN check: ${(tracks.tracks || []).map(t => t.track).join(', ') || 'no tracks'}`); return }
    const update = plan(mode, arg, tracks, versionCode)
    console.log(`DRY RUN (nothing sent to Google Play): ${describe(update, versionCode)}`)
    console.log(JSON.stringify(update, null, 2))
    return
  }

  const token = await accessToken()
  const api = async (method, url, body) => {
    const response = await fetch(url, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body && { 'Content-Type': Buffer.isBuffer(body) ? 'application/octet-stream' : 'application/json' }) },
      ...(body && { body: Buffer.isBuffer(body) ? body : JSON.stringify(body) }),
      signal: AbortSignal.timeout(body && Buffer.isBuffer(body) ? 300000 : 30000),
    })
    const result = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(`Play API ${response.status}: ${result.error?.message || response.statusText}`)
    return result
  }
  const commit = async editUrl => {
    const url = `${editUrl}:commit?changesInReviewBehavior=ERROR_IF_IN_REVIEW`
    try {
      await api('POST', url, {})
    } catch (error) {
      if (!String(error.message).includes('changesNotSentForReview')) throw error
      await api('POST', `${url}&changesNotSentForReview=true`, {})
      console.log('Play saved these changes for manual review submission in Publishing overview.')
    }
  }

  const edit = await api('POST', base, {})
  const editUrl = `${base}/${encodeURIComponent(edit.id)}`
  let committed = false
  try {
    const tracks = await api('GET', `${editUrl}/tracks`)
    if (mode === 'check') {
      const bundles = await api('GET', `${editUrl}/bundles`)
      console.log(`Play access confirmed for ${packageName}; bundle versions: ${(bundles.bundles || []).map(b => b.versionCode).join(', ') || 'none'}`)
      for (const name of ['internal', 'alpha', 'production']) {
        const releases = track(tracks, name)?.releases || []
        console.log(`${name}: ${releases.map(r => `${r.status}${r.userFraction ? ` ${Math.round(r.userFraction * 100)}%` : ''} (${(r.versionCodes || []).join(', ')})`).join('; ') || 'none'}`)
      }
      return
    }
    if (mode === 'draft') {
      const bundles = await api('GET', `${editUrl}/bundles`)
      if ((bundles.bundles || []).some(b => String(b.versionCode) === String(versionCode))) {
        throw new Error(`versionCode ${versionCode} is already on Play; increase it in app/build.gradle.kts before building again`)
      }
      const bundle = await api('POST', `https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications/${packageName}/edits/${encodeURIComponent(edit.id)}/bundles?uploadType=media`, await readFile(bundleFile))
      if (String(bundle.versionCode) !== String(versionCode)) throw new Error(`Bundle versionCode ${bundle.versionCode} differs from build.gradle.kts ${versionCode}`)
    }
    const update = plan(mode, arg, tracks, versionCode)
    if (!track(tracks, update.track)) throw new Error(`Play has no ${update.track} track`)
    await api('PUT', `${editUrl}/tracks/${update.track}`, update)
    await commit(editUrl)
    committed = true
    console.log(`Done. ${describe(update, versionCode)}${mode === 'draft' ? '. No testers received it.' : ''}`)
  } finally {
    if (!committed) await api('DELETE', editUrl).catch(() => {})
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error.message)
    process.exitCode = 1
  })
}
