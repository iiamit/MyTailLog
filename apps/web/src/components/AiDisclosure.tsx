import { AI_PROVIDERS } from "@/lib/aiDisclosure";

/** The same disclosure accompanies signup and authenticated signup completion. */
export function AiDisclosure() {
  return <div className="space-y-2 text-small text-ink-2" id="ai-disclosure">
    <p>MyTailLog uses Anthropic and OpenAI to read records and answer questions. Relevant scans, documents, aircraft details, logbook text and questions are sent to the provider used for that task. Records may contain names, signatures and other personal information.</p>
    <p>AI processing permission is required for new accounts. Keep your original records and check AI results before accepting them.</p>
    <p>{Object.values(AI_PROVIDERS).map((provider, i) => <span key={provider.id}>{i > 0 && " · "}<a href={provider.privacyUrl} target="_blank" rel="noopener noreferrer" className="font-semibold underline underline-offset-4">{provider.name} privacy policy</a></span>)}{" · "}<a href="/privacy" className="font-semibold underline underline-offset-4">MyTailLog privacy policy</a></p>
  </div>;
}
