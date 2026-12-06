import { RecordsExport } from "@/components/RecordsExport";

export default async function ExportPage({ params }: { params: Promise<{ id: string }> }) {
  return RecordsExport({ params });
}
