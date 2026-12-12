import { PageHeader } from "@/components/ui";
import { Importer } from "./importer";

export default function ImportPage() {
  return (
    <>
      <PageHeader
        title="Import leads"
        description="Upload a CSV (for Google Sheets: File → Download → CSV). Companies are deduped by domain (or by name when there's no website), contacts by email."
      />
      <Importer />
    </>
  );
}
