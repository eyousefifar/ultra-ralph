import type { SeedEdge, SeedFact, SeedUnit } from "@shared/memory/seed";

export interface StressCorpus {
  units: SeedUnit[];
  facts: SeedFact[];
  edges: SeedEdge[];
}

/**
 * The prototype's 40-hub / 4,000-fact fixture. Tests and an explicit dev call
 * only — connect seeds the authored rows and does not run this.
 */
export function buildStressCorpus(): StressCorpus {
  const subjects = [
    "tone",
    "audience",
    "cite format",
    "deadline",
    "owner",
    "channel",
    "length",
    "voice",
    "claim",
    "source",
  ];
  const predicates = ["is", "was", "includes", "limits", "names"];
  const objects = [
    "concise",
    "platform engineers",
    "link + id",
    "friday",
    "the editor",
    "the brief",
    "120 words",
    "plain",
    "four claims",
    "ADR-0008",
  ];
  const units: SeedUnit[] = [];
  const facts: SeedFact[] = [];
  const edges: SeedEdge[] = [];
  const hubs: string[] = [];
  for (let i = 0; i < 40; i += 1) {
    const id = `u-h${i}`;
    hubs.push(id);
    units.push({
      id,
      kind: "source",
      text: `Source cluster ${i}.`,
      closed: false,
    });
  }
  for (let i = 0; i < 4000; i += 1) {
    const id = `u-f${i}`;
    const subject = subjects[i % subjects.length] ?? "tone";
    const predicate = predicates[Math.floor(i / subjects.length) % predicates.length] ?? "is";
    const object = objects[(i * 3) % objects.length] ?? "concise";
    const closed = i % 23 === 0;
    units.push({
      id,
      kind: "fact",
      text: `${subject} ${predicate} ${object}.`,
      closed,
    });
    facts.push({
      id: `fr-${i}`,
      subject,
      predicate,
      object,
      unitId: id,
      state: closed ? "closed" : "approved",
    });
    const hub = hubs[i % hubs.length] ?? "u-h0";
    edges.push({
      id: `me-g${i}`,
      source: id,
      target: hub,
      type: "DERIVED_FROM",
    });
    if (i % 17 === 0 && i > 0)
      edges.push({
        id: `me-s${i}`,
        source: id,
        target: `u-f${i - 1}`,
        type: "SUPERSEDES",
      });
    if (subject === "cite format" && i < 80)
      edges.push({
        id: `me-adr${i}`,
        source: id,
        target: "u-2201",
        type: "DERIVED_FROM",
      });
    if (subject === "tone" && i < 80)
      edges.push({
        id: `me-brief${i}`,
        source: id,
        target: "u-3001",
        type: "DERIVED_FROM",
      });
  }
  return { units, facts, edges };
}
