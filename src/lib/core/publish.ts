/**
 * Auto-publish rule: publish when exact job identity and core evidence are supported
 * (title, employer, genuine official job/application link, meaningful description)
 * and there is no material identity conflict. Unknown optional facts never block.
 */
import type { PublicationState } from "../types";

export interface PublishInput {
  title: string | null;
  titleVerified: boolean;          // excerpt/structured value found in the official source
  organizationName: string | null;
  organizationVerified: boolean;
  officialSourceOk: boolean;       // fetched from the official posting / ATS (not an aggregator or snippet)
  descriptionChars: number;
  multiJob: boolean;
  notAJob: boolean;
  identityConflicts: string[];
}

export interface PublishDecision {
  state: PublicationState;
  publish: boolean;
  reasons: string[];
}

export const MIN_DESCRIPTION_CHARS = 280;

export function decidePublication(i: PublishInput): PublishDecision {
  const reasons: string[] = [];
  if (i.notAJob) reasons.push("The page does not appear to describe a single job.");
  if (i.multiJob) reasons.push("The page lists several jobs; paste the link to one specific posting.");
  if (!i.title) reasons.push("No job title could be identified.");
  else if (!i.titleVerified) reasons.push("The job title could not be verified in the official source.");
  if (!i.organizationName) reasons.push("The employer could not be identified.");
  else if (!i.organizationVerified) reasons.push("The employer could not be verified in the official source.");
  if (!i.officialSourceOk) reasons.push("The official posting could not be retrieved; only secondary information is available.");
  if (i.descriptionChars < MIN_DESCRIPTION_CHARS) reasons.push("The posting has too little description text to summarize reliably.");
  for (const c of i.identityConflicts) reasons.push(`Identity conflict: ${c}`);
  const publish = reasons.length === 0;
  return { publish, state: publish ? "published" : "needs_attention", reasons };
}
