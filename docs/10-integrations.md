# 10 — Integrations (adapter pattern; every adapter has a Mock implementation)

Each integration is a TypeScript interface in `apps/api/src/integrations/<kind>/` with `Mock`, `File` (manual import/export) and later `Api` implementations. The adapter is selected per tenant from `integration_configs`. Secrets are held in the vault. Every call is logged (request id, status, duration, no PII payloads).

## 1. Life certificate provider (v1: Mock; later: Jeevan Pramaan-type provider or a state service)
```ts
interface LifeCertificateProvider {
  fetchCertificates(since: Date): Promise<LcRecord[]>   // {providerRef, ppoNo|pensionerRef, certifiedOn, method:'FACE'|'FINGER'|'IRIS', status}
  getStatus(pensionerRef: string): Promise<LcStatus>
  initiateFromApp?(pensionerRef: string): Promise<{redirectUrl: string}>  // if the provider supports app hand-off
}
```
Daily sync job; match by PPO; unmatched records go to an exception queue. The mock returns configurable sample records (as in the prototype's "Sync certificates now").

## 2. Treasury (v1: Manual/File + Mock; later: API with the state treasury application)
```ts
interface TreasuryAdapter {
  submitBill(bill: BillPayload, paymentFile: FileRef): Promise<{submissionRef: string}>
  getStatus(submissionRef: string): Promise<{status: 'SUBMITTED'|'TOKEN'|'PASSED'|'PAID'|'REJECTED', tokenNo?: string, remarks?: string}>
  fetchPaymentResults(submissionRef: string): Promise<PaymentResult[]>   // per pensioner credited/failed
}
```
The future goal (stated by TMC): the treasury credits each pensioner directly from the pensioner-wise file. Keep the pensioner-wise payload complete (PPO, name, IFSC, account, amount, components summary) so this works without redesign.

## 3. Bank / CPPC
File-based payment instructions and response import (CSV/XLSX/fixed-width per bank). Later API (bank-specific). Optional penny-drop account validation (regulated; Phase 3+).

## 4. HRMS / payroll (employee master, last pay certificate)
v1: Excel/CSV import with mapping. Later: API pull per tenant (each corporation's HRMS differs). Imported values carry provenance (`source = HRMS_IMPORT`, batch id).

## 5. SMS / Email / WhatsApp
SMS via a DLT-registered gateway (template IDs per tenant); email via SMTP or a provider; WhatsApp later. Templates in EN/MR with variables.

## 6. e-Sign / DSC (Phase 3)
Interface `Signer.sign(pdf, signerPosting) → signedPdf`. v1 records a system approval stamp and the verification QR.

## 7. Aadhaar / e-KYC (separate regulated workstream; not in v1)
Only via an authorised AUA/KUA arrangement with consent. The interface exists, but there is no implementation until legal approval.

## 8. OCR / AI assist (Phase 4)
`DocumentExtractor.extract(file, docType) → {fields: [{key, value, confidence, page, bbox}]}`. Suggestions only; see 08 §9.

## 9. Integration status UI
Admin → Integrations shows each adapter's mode (Mock/File/API), last success, last error and a "test connection" button. Staff screens show data provenance chips (Manual, Imported, Provider, HRMS).
