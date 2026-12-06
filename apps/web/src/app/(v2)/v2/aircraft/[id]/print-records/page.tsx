import { RecordsExport } from "@/components/RecordsExport";
import { Board, BoardHead, Leaf } from "@/ui/Board";
import { PrintButton } from "../documents/PrintButton";

export const metadata = { title: "Every logbook entry" };

/** Reuse the complete records report after the earlier shell is retired. */
export default async function EntriesReport({ params }: { params: Promise<{ id: string }> }) {
  return <Board section="books">
    <BoardHead title="Every logbook entry" spine={false} actions={<PrintButton />} />
    <Leaf label="Printable records" className="min-h-0 flex-1 print:overflow-visible">
      <RecordsExport params={params} printableOnly />
    </Leaf>
  </Board>;
}
