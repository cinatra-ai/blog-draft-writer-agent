// The definition this agent ships: which flow it is, which steps it has, what each
// step calls, what its start step asks a person, what the run ends on and how the
// steps are connected. A change of the flow changes this file in the same pull request.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const oas = JSON.parse(readFileSync(join(root, "cinatra/oas.json"), "utf8"));
const refs = oas.$referenced_components;
const cinatra = oas.metadata.cinatra;
const titlesAndTypes = (list) => Object.fromEntries(list.map((entry) => [entry.title, entry.type]));
const stepsOf = (type) => Object.entries(refs).filter(([, step]) => step.component_type === type);

// The connections as sorted text, so that their place in the file does not count.
const dataWires = oas.data_flow_connections
  .map((c) => `${c.source_node.$component_ref}.${c.source_output} > ${c.destination_node.$component_ref}.${c.destination_input}`)
  .sort();
const controlWires = oas.control_flow_connections
  .map((c) => c.from_node.$component_ref + (c.from_branch ? "." + c.from_branch : "") + " > " + c.to_node.$component_ref)
  .sort();

test("the definition is an Agent Spec 26.1.0 flow that names this package", () => {
  assert.equal(oas.agentspec_version, "26.1.0");
  assert.equal(oas.component_type, "Flow");
  assert.equal(pkg.name, "@cinatra-ai/blog-draft-writer-agent");
  assert.equal(cinatra.packageName, pkg.name);
});

test("the flow asks for this model and nothing else", () => {
  assert.deepEqual(cinatra.llm, { preferredProvider: "openai", preferredModel: "gpt-5.5" });
});

test("the flow declares no toolboxes, and the context selection as its one screen", () => {
  assert.equal(cinatra.toolboxes, undefined);
  assert.deepEqual(cinatra.hitlScreens, ["@cinatra-ai/context-selection-agent:context-selector"]);
});

// A flow inside this flow would be a step of its own here.
test("the flow has exactly these steps", () => {
  const types = Object.fromEntries(Object.entries(refs).map(([id, step]) => [id, step.component_type]));
  assert.deepEqual(types, {
    "start": "StartNode",
    "brand_voice_wrap": "PluginTemplateNode",
    "brand_voice_check": "PluginExtractNode",
    "brand_voice_branch": "BranchingNode",
    "read_brand_voice": "ApiNode",
    "brand_voice_text_wrap": "PluginTemplateNode",
    "brand_voice_text": "PluginExtractNode",
    "brand_voice_text_branch": "BranchingNode",
    "brand_voice_missing": "OutputMessageNode",
    "brand_voice_more_than_one": "OutputMessageNode",
    "brand_voice_not_one": "OutputMessageNode",
    "brand_voice_unreadable": "OutputMessageNode",
    "brand_voice_too_long": "OutputMessageNode",
    "brand_voice_empty": "OutputMessageNode",
    "write": "ApiNode",
    "end": "EndNode"
  });
});

// The model steps, each with the tools it is offered.
const MODEL_STEPS = {
  "write": {
    "tools": [],
    "toolbox_ids": []
  }
};

test("the model steps call the application's model bridge under this agent's id and name no skill path", () => {
  const calls = stepsOf("ApiNode").filter(([, step]) => step.url.includes("/api/llm-bridge"));
  assert.deepEqual(calls.map(([id]) => id).sort(), Object.keys(MODEL_STEPS).sort());
  for (const [id, step] of calls) {
    assert.equal(step.url, "{{CINATRA_BASE_URL}}/api/llm-bridge");
    assert.equal(step.http_method, "POST");
    assert.equal(step.data.agent_id, "blog-draft-writer-agent");
    assert.deepEqual(step.data.cinatra_llm, cinatra.llm);
    // The bridge finds the skill from the agent id; a path here would bypass that.
    assert.equal(step.data.skill_source_path, undefined);
    assert.deepEqual([...step.metadata.cinatra.tools].sort(), [...MODEL_STEPS[id].tools].sort());
    assert.deepEqual(step.data.toolbox_ids, MODEL_STEPS[id].toolbox_ids);
  }
});

// Every other call goes to a tool of the application. The whole request is recorded.
const TOOL_CALLS = {
  "read_brand_voice": {
    "tool": "artifact_content_read",
    "input": {
      "artifactId": "{{ artifactId }}",
      "representationRevisionId": "{{ representationRevisionId }}",
      "objectType": "@cinatra-ai/brand-voice-artifact:guide"
    },
    "agent_run_id": "{{ cinatra_run_id }}"
  }
};

test("the other calls are these requests to the application's own tools", () => {
  const calls = stepsOf("ApiNode").filter(([id]) => !Object.hasOwn(MODEL_STEPS, id));
  assert.deepEqual(Object.fromEntries(calls.map(([id, step]) => [id, step.data])), TOOL_CALLS);
  for (const [id, step] of calls) {
    assert.equal(step.url, "{{CINATRA_BASE_URL}}/api/agents/passthrough", id);
    assert.equal(step.http_method, "POST", id);
    assert.ok(!Object.hasOwn(step, "toolbox_ids"), id);
  }
});

test("each branching step knows these answers", () => {
  const answers = Object.fromEntries(stepsOf("BranchingNode").map(([id, step]) => [id, step.mapping]));
  assert.deepEqual(answers, {
    "brand_voice_branch": {
      "pick": "pick",
      "none": "none",
      "more-than-one": "more-than-one",
      "not-a-brand-voice": "not-a-brand-voice"
    },
    "brand_voice_text_branch": {
      "text": "text",
      "not-a-brand-voice": "not-a-brand-voice",
      "too-long": "too-long",
      "empty": "empty"
    }
  });
});

test("the package of the brand voice it reads is a required artifact dependency", () => {
  const type = refs.read_brand_voice.data.input.objectType;
  const edges = pkg.cinatra.dependencies.filter((d) => d.packageName === type.split(":")[0]);
  assert.deepEqual(edges.map((d) => [d.kind, d.requirement]), [["artifact", "required"]]);
});

test("the start step asks for these inputs and declares the others as plumbing", () => {
  assert.equal(oas.start_node.$component_ref, "start");
  const { required, hidden } = refs.start.metadata.cinatra;
  assert.deepEqual(required, ["idea"]);
  assert.deepEqual([...hidden].sort(), ["audience", "cinatra_run_id", "length", "note", "referenceContent", "sources", "tone", "voice"]);
  assert.deepEqual([...required, ...hidden].sort(), refs.start.inputs.map((i) => i.title).sort());
  assert.deepEqual(oas.inputs.map((i) => i.title).sort(), refs.start.inputs.map((i) => i.title).sort());
});

test("the run ends on these values", () => {
  for (const outputs of [refs.end.outputs, oas.outputs]) {
    assert.deepEqual(titlesAndTypes(outputs), {
      title: "string",
      excerpt: "string",
      content: "string",
      sourcesUsed: "array",
      notes: "string",
    });
  }
});

test("the content is filed as a blog post", () => {
  const content = refs.end.outputs.find((entry) => entry.title === "content");
  assert.equal(content.cinatra.artifact.extension, "@cinatra-ai/blog-post-artifact");
});

test("the steps run in this order and hand on these values", () => {
  assert.deepEqual(controlWires, [
    "brand_voice_branch.default > brand_voice_missing",
    "brand_voice_branch.more-than-one > brand_voice_more_than_one",
    "brand_voice_branch.none > brand_voice_text_wrap",
    "brand_voice_branch.not-a-brand-voice > brand_voice_not_one",
    "brand_voice_branch.pick > read_brand_voice",
    "brand_voice_check > brand_voice_branch",
    "brand_voice_empty > end",
    "brand_voice_missing > end",
    "brand_voice_more_than_one > end",
    "brand_voice_not_one > end",
    "brand_voice_text > brand_voice_text_branch",
    "brand_voice_text_branch.default > brand_voice_unreadable",
    "brand_voice_text_branch.empty > brand_voice_empty",
    "brand_voice_text_branch.not-a-brand-voice > brand_voice_not_one",
    "brand_voice_text_branch.text > write",
    "brand_voice_text_branch.too-long > brand_voice_too_long",
    "brand_voice_text_wrap > brand_voice_text",
    "brand_voice_too_long > end",
    "brand_voice_unreadable > end",
    "brand_voice_wrap > brand_voice_check",
    "read_brand_voice > brand_voice_text_wrap",
    "start > brand_voice_wrap",
    "write > end",
  ]);
  assert.deepEqual(dataWires, [
    "brand_voice_check.artifactId > read_brand_voice.artifactId",
    "brand_voice_check.representationRevisionId > read_brand_voice.representationRevisionId",
    "brand_voice_check.verdict > brand_voice_branch.verdict",
    "brand_voice_check.verdict > brand_voice_text_wrap.pick",
    "brand_voice_text.brandVoiceText > write.brandVoiceText",
    "brand_voice_text.verdict > brand_voice_text_branch.verdict",
    "brand_voice_text_wrap.output > brand_voice_text.text",
    "brand_voice_wrap.output > brand_voice_check.text",
    "read_brand_voice.objectType > brand_voice_text_wrap.objectType",
    "read_brand_voice.text > brand_voice_text_wrap.text",
    "read_brand_voice.truncated > brand_voice_text_wrap.truncated",
    "start.audience > write.audience",
    "start.cinatra_run_id > read_brand_voice.cinatra_run_id",
    "start.cinatra_run_id > write.agent_run_id",
    "start.idea > write.idea",
    "start.length > write.length",
    "start.note > write.note",
    "start.referenceContent > write.referenceContent",
    "start.sources > write.sources",
    "start.tone > write.tone",
    "start.voice > write.voice",
    "write.content > end.content",
    "write.excerpt > end.excerpt",
    "write.notes > end.notes",
    "write.sourcesUsed > end.sourcesUsed",
    "write.title > end.title",
  ]);
});
