import ids from "../genesis-state/a1-rehearsals.json";

// An attempt ID identifies one disposable destination and mode. It conveys no authority.
export function a1Mode(id: unknown) {
    if (id === ids.ack) return "ack-drill";
    if (id === ids.full) return "full";
    return undefined;
}

export function matchesA1Mode(id: unknown, drill = false) {
    return a1Mode(id) === (drill ? "ack-drill" : "full");
}

// Only fixed, internal statements go through this mapping. Values remain SQL
// parameters. Never substitute a schema name supplied by a request or manifest.
export function rehearsalSql(statement: string): string {
    return statement.replace(/\bmb03_a1\b/g, "mb03_a1_rehearsal");
}
