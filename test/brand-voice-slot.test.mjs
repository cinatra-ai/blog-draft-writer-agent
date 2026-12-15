// The brand-voice slot of the draft writer (cinatra-ai/cinatra#4314, for the
// one brand-voice pick of cinatra-ai/cinatra#3035).
//
// The blog pipeline asks a person ONCE for the brand voice, as a list of the
// organisation's stored brand-voice artifacts with exactly one required pick,
// and hands that pick down to every step that declares a brand-voice slot. The
// host does that only for a child slot it can satisfy:
//
//   - the install check (cinatra `src/lib/extension-host-compat.ts`,
//     `checkOneCarrier`) refuses a line unless the parent's slot accepts every
//     kind the child's slot accepts, the parent's bounds sit inside the child's,
//     and both resolve the same way;
//   - the loader (cinatra `docker/wayflow/context_subflow_injection.py`) hands a
//     pick only to a slot the definition DECLARES and does not carry an
//     author-placed resolution subflow for, and wires it to the input named
//     `<slotId>ContextSlotBindings` when the definition declares more than one
//     slot (a bare `contextSlotBindings` input is then refused).
//
// Before this change the writer's only slot, `draftContext`, mixed brand voice
// with blog ideas and took up to five picks, so no single brand-voice pick could
// satisfy it. These tests read the SHIPPED flow file and manifest.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, "..");
const oas = JSON.parse(readFileSync(join(root, "cinatra", "oas.json"), "utf8"));
const refs = oas.$referenced_components;
const slots = oas.metadata?.cinatra?.contextSlots ?? [];

const BRAND_VOICE = "@cinatra-ai/brand-voice-artifact";
const PACKAGE = "@cinatra-ai/blog-draft-writer-agent";
const brandVoiceSlot = () => slots.find((s) => s.slotId === "brandVoice");

// The pick the blog pipeline makes: one required brand-voice artifact.
const PIPELINE_PICK = {
  slotId: "brandVoice",
  acceptedArtifactExtensions: [BRAND_VOICE],
  selectionMode: "interactive",
  resolutionMode: "override",
  minItems: 1,
  maxItems: 1,
};

// The three rules of the host's install check, in the host's own terms.
function installConflicts(parent, child) {
  const conflicts = [];
  const accepted = new Set(parent.acceptedArtifactExtensions);
  const unaccepted = child.acceptedArtifactExtensions.filter((e) => !accepted.has(e));
  if (unaccepted.length > 0) conflicts.push(`the child accepts ${unaccepted.join(", ")}`);
  const bounds = (s) => ({ min: s.minItems ?? 0, max: s.maxItems ?? Infinity });
  const p = bounds(parent);
  const c = bounds(child);
  if (p.min < c.min || p.max > c.max) conflicts.push("the pick falls outside the child's bounds");
  if (parent.resolutionMode !== child.resolutionMode) conflicts.push("the resolution modes differ");
  if (child.readableOnly === true && parent.readableOnly !== true) conflicts.push("read-only slot");
  return conflicts;
}

test("the writer declares a brand-voice slot of its own: brand voice only, at most one pick", () => {
  const slot = brandVoiceSlot();
  assert.ok(slot, "no context slot `brandVoice` is declared");
  assert.deepEqual(slot.acceptedArtifactExtensions, [BRAND_VOICE]);
  assert.equal(slot.selectionMode, "interactive");
  assert.equal(slot.resolutionMode, "override", "one brand voice, never a stack of them");
  assert.equal(slot.maxItems, 1);
  // Optional when the writer runs on its own, so a person with no stored brand
  // voice can still draft; the pipeline's own pick is the required one.
  assert.equal(slot.minItems, 0);
});

test("brand voice is asked for once: no other slot of the writer accepts it", () => {
  const others = slots.filter(
    (s) => s.slotId !== "brandVoice" && s.acceptedArtifactExtensions.includes(BRAND_VOICE),
  );
  assert.deepEqual(
    others.map((s) => s.slotId),
    [],
    "a second slot that offers brand voice would ask for it twice",
  );
});

test("the pipeline's single required brand-voice pick passes the host's install check for this slot", () => {
  const slot = brandVoiceSlot();
  assert.ok(slot, "no context slot `brandVoice` is declared");
  assert.deepEqual(installConflicts(PIPELINE_PICK, slot), []);
});

test("the brand-voice slot is declared only, so a parent can satisfy it", () => {
  // An author-placed subflow for the slot is a marker the loader never hands a
  // parent's pick to: the writer would pause again inside the pipeline.
  const marker = Object.values(refs).filter(
    (c) =>
      typeof c?.metadata?.cinatra?.purpose === "string" &&
      c.metadata.cinatra.purpose.endsWith("-context-resolution-for-brandVoice"),
  );
  assert.deepEqual(marker.map((c) => c.id), []);
  assert.equal(refs["context-brandVoice-subflow"], undefined);
  assert.equal(refs["context_brandVoice"], undefined);
  assert.equal(oas.metadata.cinatra.packageName, PACKAGE, "the loader finds the slot's owner by package");
});

test("the brand-voice check takes the pick by the slot's own input name, as text", () => {
  // The loader feeds the pick to the step that takes `brandVoiceContextSlotBindings`
  // (cinatra `docker/wayflow/context_subflow_injection.py`, `_consumer_edges_for_slot`:
  // any executable node of the flow's own graph). When a parent satisfies the slot,
  // `_ensure_input` gives this flow's start node that input as a string, and the
  // typed graph refuses an edge from a string into an array, so the step takes it
  // as a string. Run alone, the injected list step's array is cast to that string
  // (the runtime's cast is a JSON dump). The step that takes it is the template
  // step in front of the check; it reads nothing.
  const input = (refs.brand_voice_wrap?.inputs ?? []).find((i) => i.title === "brandVoiceContextSlotBindings");
  assert.ok(input, "the check's template step has no brand-voice input");
  assert.equal(input.type, "string");
  assert.equal(input.json_schema, undefined, "a string input carries no array schema");
  const takers = Object.entries(refs)
    .filter(([, c]) => c?.component_type !== "Flow")
    .filter(([, c]) => (c?.inputs ?? []).some((i) => i.title === "brandVoiceContextSlotBindings"))
    .map(([id]) => id);
  assert.deepEqual(takers, ["brand_voice_wrap"], "only the check's template step takes the pick");
  // Two slots: the loader refuses a bare `contextSlotBindings` input.
  for (const [id, c] of Object.entries(refs)) {
    if (c?.component_type === "Flow") continue;
    const bare = (c?.inputs ?? []).some((i) => i.title === "contextSlotBindings");
    assert.equal(bare, false, `${id} still takes the bare contextSlotBindings input`);
  }
});

test("the idea slot is declared only too: core's loader puts its context step in front of the flow", () => {
  // Neither slot carries a resolution subflow of its own: core injects both at mount,
  // with the ids of its own grammar, so no marker and no copied subflow is in this file.
  const markers = Object.values(refs).filter((c) =>
    /-context-resolution-for-/.test(c?.metadata?.cinatra?.purpose ?? ""),
  );
  assert.deepEqual(markers.map((c) => c.id), []);
  for (const id of Object.keys(refs)) {
    assert.doesNotMatch(id, /^(context_|context-.*-subflow$|ctx-)/, `${id} is a copy of core's context step`);
  }
  const slot = slots.find((s) => s.slotId === "draftContext");
  assert.ok(slot, "no context slot `draftContext` is declared");
  assert.equal(slot.selectionMode, "interactive");
});

test("the idea context still reaches the writing step, by the input the loader feeds", () => {
  // The loader wires the injected step's `contextSlotBindings` output to the executable
  // node that takes `<slotId>ContextSlotBindings` (two slots: the bare name is refused).
  // Nothing in this file feeds that input: the injected step does.
  const input = refs.write.inputs.find((i) => i.title === "draftContextContextSlotBindings");
  assert.ok(input, "the write step takes no draftContext input");
  // The port is a STRING, like the brand-voice check's: when a parent supplies the slot the loader
  // gives this flow's start node the input as a string (`_ensure_input`) and wires it to this port,
  // and the typed graph refuses an edge from a string into an array. Run alone, the injected step's
  // array is cast to the string (the runtime's cast is a JSON dump), so one string port serves both roads.
  assert.equal(input.type, "string");
  assert.equal(input.json_schema, undefined, "a string input carries no array schema");
  const feeding = oas.data_flow_connections.filter(
    (e) => e.destination_node.$component_ref === "write" && e.destination_input === "draftContextContextSlotBindings",
  );
  assert.deepEqual(feeding, [], "the loader wires this input; an edge here would be refused as a double wiring");
  assert.match(refs.write.data.user, /\{\{ draftContextContextSlotBindings \}\}/);
});

test("every slot's consumer port is a string, so a parent can hand the slot down (the loader's input is a string)", () => {
  // The loader's parent-satisfied road creates `<slotId>ContextSlotBindings` on the flow and its
  // start node as a STRING and draws an edge from it to every executable node that takes that
  // input; a consumer that declares anything but a string would be a refused edge (string -> array).
  for (const slot of slots) {
    const title = `${slot.slotId}ContextSlotBindings`;
    const takers = Object.entries(refs)
      .filter(([, c]) => c?.component_type !== "Flow")
      .flatMap(([id, c]) => (c?.inputs ?? []).filter((i) => i.title === title).map((i) => [id, i.type, i.json_schema]));
    assert.ok(takers.length > 0, `no step takes ${title}: the slot has no consumer`);
    for (const [id, type, schema] of takers) {
      assert.equal(type, "string", `${id} takes ${title} as ${type}`);
      assert.equal(schema, undefined, `${id} takes ${title} with an array schema`);
    }
  }
});

test("declares exactly these context slots, field for field", () => {
  // The declaration is what core's loader reads to inject the context steps and what the host reads to
  // draw them: `selectionMode` decides whether a person is asked or the run preselects (autonomous
  // preselects, interactive waits), `resolutionMode`, the bounds and the accepted artifact types decide
  // what the screen offers and how many picks it takes, and the order is the order the pauses run in.
  // Written out literally, so a change of any field of either slot fails this test.
  assert.deepEqual(slots, [
    {
      slotId: "brandVoice",
      acceptedArtifactExtensions: ["@cinatra-ai/brand-voice-artifact"],
      selectionMode: "interactive",
      resolutionMode: "override",
      minItems: 0,
      maxItems: 1,
    },
    {
      slotId: "draftContext",
      acceptedArtifactExtensions: ["@cinatra-ai/blog-idea-artifact"],
      selectionMode: "interactive",
      resolutionMode: "accumulate",
      minItems: 0,
      maxItems: 5,
    },
  ]);
});

test("the two context pauses keep their order: brand voice first, then the idea context", () => {
  // The loader puts the injected context steps in front of the flow in the order the slots
  // are DECLARED (cinatra `docker/wayflow/context_subflow_injection.py`, `_inject_into_definition`:
  // `pending` keeps the declaration order and each step is chained after the one before).
  // Before the idea slot's own copy went, the mounted run paused for the brand voice first
  // (injected in front of the flow) and then for the idea context (the copy sat behind it).
  // Declaring `brandVoice` first keeps exactly that order.
  assert.deepEqual(
    slots.map((s) => s.slotId),
    ["brandVoice", "draftContext"],
  );
  // And the first step of the flow itself runs right after both pauses.
  const fromStart = oas.control_flow_connections.filter((e) => e.from_node.$component_ref === "start");
  assert.deepEqual(fromStart.map((e) => e.to_node.$component_ref), ["brand_voice_wrap"]);
});

test("the read step reads the picked brand voice's text through the host's content read, bound to the brand-voice type", () => {
  // The pick names a stored artifact and carries none of its text. The flow's own
  // check (test/brand-voice-steps.test.mjs) takes the one picked ref from it, and
  // the host's own content read reads that ref's words: artifact_content_read,
  // admitted by the run package's declared brand-voice dependency and bound to
  // the brand-voice type (cinatra `src/lib/extension-scoped-tools.ts`,
  // `runArtifactRead`). The package ships no code for it.
  const read = refs.read_brand_voice;
  assert.ok(read, "the flow has no read step");
  assert.equal(read.component_type, "ApiNode");
  assert.equal(read.url, "{{CINATRA_BASE_URL}}/api/agents/passthrough");
  assert.equal(read.http_method, "POST");
  assert.deepEqual(read.data, {
    tool: "artifact_content_read",
    input: {
      artifactId: "{{ artifactId }}",
      representationRevisionId: "{{ representationRevisionId }}",
      objectType: "@cinatra-ai/brand-voice-artifact:guide",
    },
    agent_run_id: "{{ cinatra_run_id }}",
  });
  assert.deepEqual(
    read.outputs.map((o) => [o.title, o.type]),
    [
      ["objectType", "string"],
      ["text", "string"],
      ["truncated", "boolean"],
    ],
  );
  assert.ok(
    oas.data_flow_connections.some(
      (e) =>
        e.source_node.$component_ref === "start" &&
        e.source_output === "cinatra_run_id" &&
        e.destination_node.$component_ref === "read_brand_voice" &&
        e.destination_input === "cinatra_run_id",
    ),
    "the read step is not given the run",
  );
});

test("the writing step writes from the brand voice's text, after it is checked", () => {
  const titles = refs.write.inputs.map((i) => i.title);
  assert.ok(!titles.includes("brandVoiceContextSlotBindings"), "the write step still takes the references");
  const input = refs.write.inputs.find((i) => i.title === "brandVoiceText");
  assert.ok(input, "the write step takes no brand-voice text");
  assert.equal(input.type, "string");
  const edges = oas.data_flow_connections.filter((e) => e.destination_node.$component_ref === "write" && e.destination_input === "brandVoiceText");
  assert.deepEqual(
    edges.map((e) => [e.source_node.$component_ref, e.source_output]),
    [["brand_voice_text", "brandVoiceText"]],
  );
  assert.match(refs.write.data.user, /\{\{ brandVoiceText \}\}/);
  assert.doesNotMatch(refs.write.data.user + refs.write.data.system, /brandVoiceContextSlotBindings/);
  const into = (id) => oas.control_flow_connections.filter((e) => e.to_node.$component_ref === id).map((e) => e.from_node.$component_ref);
  assert.deepEqual(into("write"), ["brand_voice_text_branch"], "the write step runs right after the text's check");
  assert.deepEqual(into("brand_voice_wrap"), ["start"], "the check is the flow's first step; core's two context steps run in front of it");
});
