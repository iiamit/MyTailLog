import { Readable } from "node:stream";
import { Zip, ZipPassThrough } from "fflate";
import {
  PACKET_MAX_BYTES,
  annualPacketText,
  type AnnualPacket,
  type PacketEvidence,
} from "./annualPacket";

/** How a hand-off preset (lib/handoff.ts) names its PDF and heads its index; the annual packet uses the defaults. */
export type ArchiveOptions = {
  /** The PDF's name at the root of the ZIP (default annual-summary.pdf). */
  pdfName?: string;
  /** Lines put above the records text in README.txt, e.g. who the ZIP is for and what was left out. */
  preface?: string[];
  /**
   * Replaces the annual packet's records text in README.txt. A hand-off passes its own summary so its ZIP carries
   * no annual warnings, AD rationale or other out-of-preset content.
   */
  body?: string;
  /** Replaces the packet fields in manifest.json (selectedEvidence is always added), for the same reason. */
  manifest?: Record<string, unknown>;
};

/** One source file at a time, with stream backpressure; a missing selection fails the download. */
export function annualArchive(
  packet: AnnualPacket,
  pdf: Buffer,
  selected: PacketEvidence[],
  read: (e: PacketEvidence) => Promise<Uint8Array | null>,
  options: ArchiveOptions = {},
): ReadableStream<Uint8Array> {
  async function* chunks() {
    const pending: Uint8Array[] = [];
    let failure: Error | null = null;
    let total = 0;
    const archive = new Zip((error, bytes) => {
      if (error) failure = error;
      total += bytes.length;
      if (total > PACKET_MAX_BYTES)
        failure = new Error("The packet exceeds the 100 MB download limit.");
      if (!failure && bytes.length) pending.push(bytes.slice());
    });
    const add = (name: string, data: Uint8Array) => {
      const file = new ZipPassThrough(name);
      archive.add(file);
      file.push(data, true);
      if (failure) throw failure;
    };
    const enc = new TextEncoder();
    const manifest = {
      ...(options.manifest ?? packet),
      selectedEvidence: selected.map((e) => ({
        id: e.id,
        kind: e.kind,
        fileName: e.fileName,
      })),
    };
    add(options.pdfName ?? "annual-summary.pdf", pdf);
    add(
      "README.txt",
      enc.encode(
        (options.preface?.length ? options.preface.join("\n") + "\n\n" : "") +
          (options.body ?? annualPacketText(packet)) +
          "\n\nIncluded files\n" +
          selected.map((e) => e.fileName).join("\n"),
      ),
    );
    add("manifest.json", enc.encode(JSON.stringify(manifest, null, 2)));
    while (pending.length) yield pending.shift()!;
    try {
      for (const source of selected) {
        const bytes = await read(source);
        if (!bytes)
          throw new Error(
            `Selected evidence could not be read: ${source.label}`,
          );
        add(source.fileName, bytes);
        while (pending.length) yield pending.shift()!;
      }
      archive.end();
      if (failure) throw failure;
      while (pending.length) yield pending.shift()!;
    } finally {
      archive.terminate();
    }
  }
  return Readable.toWeb(Readable.from(chunks())) as ReadableStream<Uint8Array>;
}
