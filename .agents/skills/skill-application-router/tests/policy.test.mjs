import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
const raw=await readFile(new URL("../SKILL.md",import.meta.url),"utf8");
const core=raw.replace(/\s+/g," ");
const migration=(await readFile(new URL("../references/migration-boundaries.md",import.meta.url),"utf8")).replace(/\s+/g," ");
function has(s,...phrases){for(const p of phrases)assert.ok(s.includes(p),p);}
test("stable optional router identity",()=>{assert.match(raw,/name: skill-application-router/);has(core,"A clear single-skill request can go directly","Do not install, activate or invoke this router merely");});
test("operation boundaries include definition updates",()=>has(core,"Install/update definition","A report-only target remains read-only","Installing a definition does not establish implementation"));
test("custom authority and system skill exception",()=>has(core,"Never substitute `.local/custom_skills/`","Platform-provided system skills may legitimately exist only under `.local/skills/`"));
test("authorized absent destination is allowed but requirements are not invented",()=>has(core,"even when the destination does not yet exist","Do not invent missing requirements"));
test("companions differ from competing alternatives",()=>has(core,"do not ask the user to choose between complementary skills","For genuinely competing alternatives","not independent authorized work"));
test("no duplicate downstream policy or catalog gate",()=>has(core,"Do not hardcode another skill's workload tiers","No command catalog","Do not add a catalog freshness gate"));
test("review is not automatic and existing obligations survive",()=>has(core,"Do not create an independent reviewer","This router contains no reviewer orchestration engine","Preserve existing required obligations"));
test("no new backup or host machinery",()=>has(core,"No mandatory Remix, original receipt, new approval service","Use only live supported task interfaces"));
test("legacy inventory and inactive status survive",()=>has(migration,"Inspect current canonical variants","preserve inactive status unless activation is explicitly authorized","retain its exact historical contract/snapshot"));
test("walkthrough does not publish or prove platform behavior",()=>has(migration,"policy tests examine text, not platform routing","Do not publish tasks or mutate project activation"));
