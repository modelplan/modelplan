// SPDX-License-Identifier: MIT
import { z } from "zod";
const text = z.string().min(1).max(4000);
const id = z.string().regex(/^[\w:.-]{1,160}$/);
const number = z.number().finite().nonnegative();
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const date = text.refine((value) => Number.isFinite(Date.parse(value)));
const url = z.string().url().refine((value) => value.startsWith("https://"));
const knowledgeProductSchema = z.object({
  id: id,
  name: text,
  vendor: text,
  category: z.enum(["direct", "tool", "aggregator", "api", "unknown"])
}).strict();
const knowledgeEntrySchema = z.object({
  id: id,
  upstreamPlanId: id,
  productId: id,
  tierGroupId: id,
  name: text,
  nameEn: z.string().max(4000),
  upstreamNames: z.array(text),
  billing: z.enum(["subscription", "metered"]),
  scenario: z.string().max(4000),
  region: z.enum(["cn", "international", "us", "unknown"]),
  generation: z.string().max(100),
  formalPlanId: id.nullable(),
  mappingStatus: z.enum(["unmapped", "linked"])
}).strict();
const workloadKinds = [
  "standard", "lowCache", "anthropic", "gemini", "geminiHelium", "measured", "unknown"
] as const;

const knowledgeObservationSchema = z.object({
  id: id,
  entryId: id,
  upstreamModel: text,
  formalModelId: id.nullable(),
  upstreamGeneration: z.string().max(100),
  price: z.object({
    amount: number.nullable(),
    currency: z.string().max(10),
    period: z.enum(["month", "year", "usage", "unknown"]),
    upstreamAmount: number.nullable(),
    monthlyEquivalent: number.nullable(),
    comparisonMonthlyUsd: number.nullable(),
    status: z.literal("upstream-observation")
  }).strict(),
  economics: z.object({
    monthlyTokens: number.nullable(),
    effectiveUsdPerMillionTokens: number.nullable(),
    upstreamEffectiveUsdPerMillionTokens: number.nullable(),
    unmeteredPromotion: z.boolean(),
    promotionUntil: z.string().nullable(),
    sharedPool: z.enum(["shared", "unknown", "not-applicable"]),
    additiveCapacity: z.literal(false),
    comparisonEligible: z.boolean(),
    diagnostics: z.array(text)
  }).strict(),
  workload: z.object({
    kind: z.string().transform((kind) => workloadKinds.find((known) => known === kind) ?? "unknown"),
    cache: number.max(1).nullable(),
    input: number.max(1).nullable(),
    output: number.max(1).nullable(),
    cacheWrite: number.max(1).nullable(),
    monthWeeks: number.nullable(),
    saturatedUsage: z.literal(true),
    contextAndEffort: z.literal("source-specific-or-unknown")
  }).strict(),
  sample: z.object({
    label: z.string().max(4000),
    kind: z.string().max(100),
    precision: z.enum(["day", "month", "range", "unknown"]),
    derivedFrom: z.string().max(4000)
  }).strict(),
  confidence: z.enum(["high", "medium", "low", "unknown"]),
  evidence: z.object({
    sourceLabel: z.string().max(4000),
    sourceUrl: url,
    links: z.array(url),
    note: z.string().max(4000),
    observedAt: date,
    recordHash: hash
  }).strict()
}).strict();
const knowledgeChangeSchema = z.object({
  id: id,
  kind: z.enum(["added", "updated", "withdrawn", "assumptions-review"]),
  observationId: id.nullable(),
  beforeHash: hash.nullable(),
  afterHash: hash.nullable(),
  sourceCommit: z.string().regex(/^[a-f0-9]{40}$/),
  observedAt: date,
  status: z.enum(["published-observation", "review-required"])
}).strict();
const clock = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
const knowledgeCalendarLeadSchema = z.object({
  id: id,
  entryId: id,
  status: z.literal("UNVERIFIED"),
  formalPlanId: z.null(),
  formalModelId: z.null(),
  personalQualification: z.literal("unknown"),
  requiresOfficialReview: z.literal(true),
  observationIds: z.array(id).min(1),
  sourceCommit: z.string().regex(/^[a-f0-9]{40}$/),
  sourceHash: hash,
  evidence: z.array(
    z.object({
      observationId: id,
      recordHash: hash,
      sourceUrl: url,
      originalText: text,
      observedAt: date
    }).strict()
  ).min(1),
  proposed: z.object({
    kind: z.enum([
      "recurring-window",
      "time-dependent-pricing",
      "limited-promotion"
    ]),
    timezone: z.string().max(100).refine((value) => {
      try {
        new Intl.DateTimeFormat("en", { timeZone: value });
        return true;
      } catch {
        return false;
      }
    }).nullable(),
    windows: z.array(
      z.object({
        start: clock,
        end: clock,
        weekdays: z.array(z.number().int().min(1).max(7)).max(7)
      }).strict().refine(
        (window) => window.start !== window.end && new Set(window.weekdays).size === window.weekdays.length
      )
    ),
    coefficient: z.object({
      value: z.number().finite().positive(),
      meaning: z.enum([
        "deduction-multiplier",
        "price-multiplier",
        "capacity-multiplier"
      ])
    }).strict().nullable(),
    validUntil: date.nullable(),
    conditions: z.array(text)
  }).strict()
}).strict();
export const planKnowledgeSchema = z.object({
  schemaVersion: z.literal(1),
  revision: text,
  source: z.object({
    id: z.literal("real-api-pricing"),
    name: z.literal("Real API Pricing"),
    url: url,
    commit: z.string().regex(/^[a-f0-9]{40}$/),
    adoptedHash: hash,
    conventionsHash: hash,
    capturedAt: date,
    mappingRevision: text,
    parserVersion: z.literal(1),
    attribution: text
  }).strict(),
  assumptions: z.object({
    formula: text,
    tokenPolicy: text,
    unmeteredPolicy: text,
    calculationVersion: text,
    monthWeeks: number,
    exchangeRate: z.object({
      value: number,
      units: z.literal("CNY per USD"),
      date: text,
      sourceUrl: url
    }).strict(),
    capacityMeaning: z.literal("scenario-estimate-at-saturated-usage"),
    confidenceMeaning: z.literal("upstream-evidence-grade-not-probability")
  }).strict(),
  products: z.array(knowledgeProductSchema),
  entries: z.array(knowledgeEntrySchema),
  observations: z.array(knowledgeObservationSchema),
  changes: z.array(knowledgeChangeSchema),
  calendarLeads: z.array(knowledgeCalendarLeadSchema).optional(),
  reconciliation: z.object({
    sourceRows: z.number().int().nonnegative(),
    subscriptionRows: z.number().int().nonnegative(),
    apiRows: z.number().int().nonnegative(),
    subscriptionKeys: z.number().int().nonnegative(),
    apiKeys: z.number().int().nonnegative(),
    unmappedEntries: z.number().int().nonnegative()
  }).strict()
}).strict().superRefine((knowledge, ctx) => {
  const products = new Set(knowledge.products.map((row) => row.id));
  const entries = new Map(knowledge.entries.map((row) => [row.id, row]));
  const observations = new Set(knowledge.observations.map((row) => row.id));
  const leads = knowledge.calendarLeads ?? [];
  const byObservation = new Map(
    knowledge.observations.map((row) => [row.id, row])
  );
  if (new Set(leads.map((row) => row.id)).size !== leads.length || leads.some(
    (lead) => !entries.has(lead.entryId) || lead.sourceCommit !== knowledge.source.commit || lead.sourceHash !== knowledge.source.adoptedHash || new Set(lead.observationIds).size !== lead.observationIds.length || lead.evidence.length !== lead.observationIds.length || new Set(lead.evidence.map((row) => row.observationId)).size !== lead.evidence.length || lead.evidence.some((evidence) => {
      const observation = byObservation.get(evidence.observationId);
      return !lead.observationIds.includes(evidence.observationId) || observation?.entryId !== lead.entryId || observation.evidence.recordHash !== evidence.recordHash || observation.evidence.sourceUrl !== evidence.sourceUrl || observation.evidence.observedAt !== evidence.observedAt;
    })
  ))
    ctx.addIssue({
      code: "custom",
      message: "knowledge_calendar_lead_reference_mismatch"
    });
  const usedEntries = new Set(
    knowledge.observations.map((row) => row.entryId)
  );
  const subscriptions = knowledge.observations.filter(
    (row) => entries.get(row.entryId)?.billing === "subscription"
  );
  const summary = knowledge.reconciliation;
  if (products.size !== knowledge.products.length || entries.size !== knowledge.entries.length || observations.size !== knowledge.observations.length || usedEntries.size !== entries.size || knowledge.entries.some(
    (row) => !products.has(row.productId) || row.mappingStatus === "linked" !== (row.formalPlanId !== null)
  ) || knowledge.observations.some((row) => !entries.has(row.entryId)) || summary.sourceRows !== knowledge.observations.length || summary.subscriptionRows !== subscriptions.length || summary.apiRows !== knowledge.observations.length - subscriptions.length || summary.subscriptionKeys !== knowledge.entries.filter((row) => row.billing === "subscription").length || summary.apiKeys !== knowledge.entries.filter((row) => row.billing === "metered").length || summary.unmappedEntries !== knowledge.entries.filter((row) => row.mappingStatus === "unmapped").length)
    ctx.addIssue({
      code: "custom",
      message: "knowledge_reconciliation_or_reference_mismatch"
    });
});
