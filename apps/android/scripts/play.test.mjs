// node --test scripts/play.test.mjs (CI android job). Never calls Google: the dry run reads no credentials and the
// test replaces fetch so any network call fails the test.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { draftReleases, haltRelease, plan, promoteDraft, promotedRelease, stagedRelease } from './play.mjs'

const script = join(dirname(fileURLToPath(import.meta.url)), 'play.mjs')
const internalDone = (vc, production = []) => ({
  tracks: [
    { track: 'internal', releases: [{ status: 'completed', versionCodes: [String(vc)] }] },
    { track: 'production', releases: production },
  ],
})

function dryRun(args, tracks) {
  const dir = mkdtempSync(join(tmpdir(), 'play-'))
  const file = join(dir, 'tracks.json')
  writeFileSync(file, JSON.stringify(tracks))
  return execFileSync(process.execPath, [script, ...args, '--dry-run', '--tracks', file, '--version-code', '107'], {
    encoding: 'utf8',
    // Credentials that don't exist: a dry run must never need them.
    env: { ...process.env, MYTAILLOG_PLAY_CREDENTIALS: join(dir, 'missing.json') },
  })
}

test('the dry run of the first rollout step shows inProgress at 5% and needs no credentials', () => {
  const out = dryRun(['rollout', '5'], internalDone(107, [{ status: 'completed', versionCodes: ['106'] }]))
  assert.match(out, /DRY RUN \(nothing sent to Google Play\): production: versionCode 107 inProgress at 5% of users/)
  const update = JSON.parse(out.slice(out.indexOf('{')))
  assert.deepEqual(update, {
    track: 'production',
    releases: [
      { status: 'completed', versionCodes: ['106'] },
      { status: 'inProgress', versionCodes: ['107'], userFraction: 0.05 },
    ],
  })
})

test('the dry run of halt marks the rollout halted', () => {
  const out = dryRun(['halt'], internalDone(107, [{ status: 'completed', versionCodes: ['106'] }, { status: 'inProgress', versionCodes: ['107'], userFraction: 0.2 }]))
  assert.match(out, /rollout halted \(107\)/)
  assert.match(out, /"status": "halted"/)
  assert.match(out, /"userFraction": 0.2/)
})

test('a dry run never touches the network', async () => {
  const real = globalThis.fetch
  globalThis.fetch = () => { throw new Error('network used in a dry run') }
  try {
    const { main } = await import('./play.mjs')
    const dir = mkdtempSync(join(tmpdir(), 'play-'))
    const file = join(dir, 'tracks.json')
    writeFileSync(file, JSON.stringify(internalDone(107)))
    await main(['rollout', '5', '--dry-run', '--tracks', file, '--version-code', '107'])
    await main(['halt', '--dry-run', '--tracks', file, '--version-code', '107']).then(
      () => assert.fail('halt with nothing in progress must refuse'),
      e => assert.match(e.message, /No production rollout/),
    )
  } finally {
    globalThis.fetch = real
  }
})

test('staged steps go up through 5, 20, 50 and complete at 100', () => {
  let tracks = internalDone(107, [{ status: 'completed', versionCodes: ['106'] }])
  for (const [pct, want] of [[5, 0.05], [20, 0.2], [50, 0.5]]) {
    const releases = stagedRelease(tracks, '107', pct)
    assert.equal(releases.at(-1).status, 'inProgress')
    assert.equal(releases.at(-1).userFraction, want)
    assert.deepEqual(releases[0], { status: 'completed', versionCodes: ['106'] }, 'the build others are on stays served')
    tracks = { tracks: [tracks.tracks[0], { track: 'production', releases }] }
  }
  assert.deepEqual(stagedRelease(tracks, '107', 100), [{ status: 'completed', versionCodes: ['107'] }])
})

test('a halted rollout resumes at the next step, never lower', () => {
  const tracks = internalDone(107, [{ status: 'halted', versionCodes: ['107'], userFraction: 0.2 }])
  assert.equal(stagedRelease(tracks, '107', 50).at(-1).status, 'inProgress')
  assert.throws(() => stagedRelease(tracks, '107', 5), /can't lower/)
})

test('a rollout needs the build released internally, and only the agreed steps', () => {
  assert.throws(() => stagedRelease({ tracks: [] }, '107', 5), /released internally/)
  assert.throws(() => stagedRelease(internalDone(107), '107', 10), /Rollout steps are 5, 20, 50, 100/)
  assert.throws(() => haltRelease(internalDone(107)), /No production rollout/)
})

test('draft, internal and closed keep their earlier rules', () => {
  assert.deepEqual(draftReleases([{ status: 'completed', versionCodes: ['1'] }, { status: 'draft', versionCodes: ['2'] }], 3), [
    { status: 'completed', versionCodes: ['1'] }, { status: 'draft', versionCodes: ['3'] },
  ])
  assert.deepEqual(promoteDraft([{ status: 'draft', versionCodes: ['3'] }], 3), [{ status: 'completed', versionCodes: ['3'] }])
  assert.throws(() => promoteDraft([{ status: 'completed', versionCodes: ['2'] }], 3), /No internal draft/)
  assert.deepEqual(promotedRelease([{ status: 'completed', versionCodes: ['6'] }], 6), [{ status: 'completed', versionCodes: ['6'] }])
  assert.deepEqual(plan('closed', null, internalDone(107), '107'), { track: 'alpha', releases: [{ status: 'completed', versionCodes: ['107'] }] })
})
