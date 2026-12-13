"use client";

import { useState } from "react";

type Answer = "yes" | "no" | "unknown";
type Props = {
  title: string;
  criteria: string[];
  topics: string[];
  query: string;
  answers: Record<string, Answer>;
  onChange: (answers: Record<string, Answer>) => void;
};

function distinct(values: string[]): string[] {
  return [...new Set((values ?? []).map(value => value.trim()).filter(Boolean))];
}

export function ScholarshipCheck({ title, criteria, topics, query, answers, onChange }: Props) {
  const rules = distinct(criteria);
  const term = query.trim().toLowerCase();
  const matches = distinct(topics).filter(tag => term && tag.toLowerCase().includes(term));
  const count = (answer: Answer) => rules.filter(rule => Object.hasOwn(answers, rule) && answers[rule] === answer).length;
  const gaps = count("no");
  const unknown = rules.length - gaps - count("yes");

  return (
    <section aria-label={`Eligibility for ${title}`} style={{ overflowWrap: "anywhere", color: "#15243A" }}>
      <h3>Eligibility</h3>
      {matches.length > 0 && <p>Topic match for your search: {matches.join(", ")}. This does not establish eligibility.</p>}
      {rules.length === 0 ? (
        <p>No criteria listed. Ask the sponsor about eligibility before applying.</p>
      ) : (
        <>
          <p>Compare your situation with each listed criterion. Only the sponsor can confirm eligibility.</p>
          <p>Answers stay on this page and clear when you leave or reload.</p>
          {rules.map(rule => (
            <label key={rule} style={{ display: "grid", gap: 6, marginBlock: 14 }}>
              <strong>{rule}</strong>
              <select
                style={{ width: "100%", minWidth: 0, minHeight: 44, padding: 8, fontSize: 16,
                  color: "#15243A", background: "white", border: "1px solid #64748B", borderRadius: 8 }}
                value={Object.hasOwn(answers, rule) ? answers[rule] : "unknown"}
                onChange={event => onChange({ ...answers, [rule]: event.target.value as Answer })}
              >
                <option value="unknown">Need to check</option>
                <option value="yes">I meet this</option>
                <option value="no">I don’t meet this</option>
              </select>
            </label>
          ))}
          <div role="status" aria-live="polite" style={{ background: "#F1F5F9", borderRadius: 12, padding: 14 }}>
            <strong>{count("yes")} of {rules.length} marked met · {unknown} to check · {gaps} possible {gaps === 1 ? "gap" : "gaps"}</strong>
            <p style={{ marginBottom: 0 }}>
              {gaps > 0 ? "Ask the sponsor whether the gaps you marked rule out an application."
                : unknown > 0 ? "Check the remaining criteria with the sponsor."
                : "You marked every criterion met. You can now review the application requirements."}
            </p>
          </div>
          <button type="button" disabled={!Object.keys(answers).length} onClick={() => onChange({})}
            style={{ minHeight: 44, textDecoration: "underline" }}>Reset answers</button>
        </>
      )}
    </section>
  );
}

export function useScholarshipChecks() {
  const [byListing, setByListing] = useState<Record<string, Props["answers"]>>({});
  return (id: string) => ({
    answers: Object.hasOwn(byListing, id) ? byListing[id] : {},
    onChange: (answers: Props["answers"]) => setByListing(previous => ({ ...previous, [id]: answers })),
  });
}
