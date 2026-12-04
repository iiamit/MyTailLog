import type { Metadata } from "next";
import Link from "next/link";
import { MarketingSection, MarketingShell } from "@/components/MarketingShell";

export const metadata: Metadata = {
  title: "Privacy policy",
  description: "How MyTailLog handles account, aircraft, logbook and mobile app data.",
};

export default function PrivacyPage() {
  return (
    <MarketingShell
      group="about"
      title="Privacy"
      current="/privacy"
      lede="How MyTailLog handles your data. This policy covers the MyTailLog website and its iOS and Android apps. Updated December 4, 2026."
      toc={[
        { id: "collect", title: "What we collect" },
        { id: "use", title: "How we use it" },
        { id: "share", title: "Who receives it" },
        { id: "control", title: "Access, export and deletion" },
        { id: "security", title: "Security and contact" },
      ]}
    >
      <div>
        <MarketingSection id="collect" title="What we collect" first>
          <p>
            Your account uses an email address and sign-in credentials. When you use MyTailLog, you may
            add aircraft details, maintenance records, logbook scans, documents, inspection and
            AD tracking data, squawks, expenses, invoices, and notes. The mobile app keeps a local copy of
            records and files you choose to sync so you can work offline.
          </p>
          <p>
            If you enable reminders, we store a device notification token and your reminder settings.
            If you connect an outside service or add your own AI key, we store the connection details
            needed to provide that feature. We also process the requests and errors needed to run and
            secure the service.
          </p>
          <p>
            If you arrive at the website from a tagged link (such as one with <code>?ref=</code>) or
            from another site, a first-party cookie records that link&apos;s tag, the other site&apos;s
            name, and the page you landed on. If you create an account within the hour, we save that
            on your profile, together with your answer to &ldquo;How did you hear about
            MyTailLog?&rdquo; if you give one. We use it only to count which channels bring new owners.
            There are no third-party analytics or advertising trackers, and no page-view tracking.
          </p>
          <p>
            On Android, Google Play may provide the campaign link that led to installation. We keep
            only its source, medium and campaign tags, once, on a new account whose source is still
            empty. This first-party attribution helps us understand how owners find MyTailLog; it
            does not include an advertising identifier or a history of your activity.
          </p>
          <p>
            If an owner sends you a record room link, opening it shows only the records they chose,
            until the link expires or they revoke it. Each time you open it we record the time, your
            browser&apos;s user agent and a hash of your IP address that changes daily, so the owner can
            see how many times the link was used. We never store the IP address itself.
          </p>
        </MarketingSection>
        <MarketingSection id="use" title="How we use it">
          <p>
            We use this data to show your aircraft records, sync your devices, extract text from scans,
            answer your questions about records, create backups you request, and send reminders you
            enable. We may send a small number of setup emails based on the steps you have completed,
            such as adding an aircraft or reviewing scanned pages. MyTailLog does not train AI models on your data.
          </p>
          <p>
            For AI reading and questions, the relevant scans, documents, aircraft details, logbook text
            and questions are sent to Anthropic or OpenAI. Those records may contain names, signatures
            and other personal information. This also covers document analysis, report reading and
            finding equipment or maintenance details. Their handling of API traffic is governed by
            their terms. You can provide your own provider key in Settings if you prefer those calls
            under your account.
          </p>
          <p>
            New accounts must explicitly agree to this AI data sharing during signup before using
            MyTailLog, including accounts created with Apple, Google or an email link. Accounts that
            existed before this requirement was introduced are exempt from the signup step; an
            exemption is not recorded as an agreement. You can review AI permission in Settings.
            Withdrawing permission stops new AI processing and, for accounts subject to the
            requirement, access to the platform until permission is given again. It does not delete
            original records. Account deletion remains available separately.
          </p>
        </MarketingSection>
        <MarketingSection id="share" title="Who receives it">
          <p>
            People you invite can see the aircraft data their viewer or editor access permits. The
            hosted service uses Supabase for accounts and data, Google Cloud for hosting and private
            file storage, Firebase Cloud Messaging or Apple Push Notification service for enabled
            device reminders, and email delivery for reminders and service messages. Optional Dropbox,
            Google Drive, MyFlightBook, or other connections are used only when you set them up.
          </p>
          <p>
            The operator of mytaillog.com can access hosted data to run and support the service.
            MyTailLog does not sell aircraft records or use them for advertising.
          </p>
        </MarketingSection>
        <MarketingSection id="control" title="Access, export and deletion">
          <p>
            You can export your records from the web app, remove an aircraft, revoke a sharing
            invitation or connected app, and turn off reminders or setup emails separately in Profile.
            Every setup email also has an unsubscribe link. To request deletion of your account
            and associated data, use the <Link href="/account-deletion">account deletion page</Link>.
            We verify requests before carrying them out and explain any effect on shared aircraft.
          </p>
          <p>
            Signing out of the mobile app removes its local account copy. Records you explicitly
            exported or backed up to your own storage remain under your control.
          </p>
        </MarketingSection>
        <MarketingSection id="security" title="Security and contact">
          <p>
            Aircraft data is access controlled by account and sharing permissions. Uploaded files
            are private, and the mobile app excludes its local records from Android backup. We use
            encrypted connections for data in transit; some third-party connection secrets are
            additionally encrypted at rest. No system can promise perfect security.
          </p>
          <p>
            Questions or privacy requests: <a href="mailto:mytaillog@iamit.org">mytaillog@iamit.org</a>.
          </p>
        </MarketingSection>
      </div>
    </MarketingShell>
  );
}
