// A text leaf answers from its inputs. Its bridge node declares an empty
// toolbox list, and its own instructions say so — the declaration alone is not
// enough, and instructions alone would forbid tools the turn still carries.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const oas = JSON.parse(
  readFileSync(join(__dirname, "..", "cinatra", "oas.json"), "utf8"),
);

function bridgeNodes(node, depth = 0, out = []) {
  if (!node || typeof node !== "object" || depth > 8) return out;
  const refs = node.$referenced_components;
  if (refs && typeof refs === "object") {
    for (const comp of Object.values(refs)) {
      if (!comp || typeof comp !== "object") continue;
      if (
        comp.component_type === "ApiNode" &&
        typeof comp.url === "string" &&
        comp.url.includes("/api/llm-bridge")
      ) {
        out.push(comp);
      }
      bridgeNodes(comp, depth + 1, out);
    }
  }
  return out;
}

const bridges = bridgeNodes(oas);

test("every bridge node declares an explicit, empty toolbox list", () => {
  assert.ok(bridges.length > 0);
  for (const node of bridges) {
    assert.ok(
      Object.prototype.hasOwnProperty.call(node.data || {}, "toolbox_ids"),
      "an omitted list makes the host attach its default toolbox to the turn",
    );
    assert.deepEqual(node.data.toolbox_ids, []);
  }
});

test("and says so in its own instructions", () => {
  const disclaimer =
    /NO MCP primitives|MUST NOT call any (MCP|tool)|Never call any tool|Do NOT call any (MCP )?tool|Do not call any tool|no MCP primitives/i;
  for (const node of bridges) {
    assert.match(node.data.system, disclaimer);
  }
});

// The step's tool offer (cinatra-ai/cinatra#6431). A model step that declares no
// tool list is offered the whole toolbox at run time. The step here works from its
// inputs alone: its text calls no tool and the package has no skill, so it
// declares the empty list, which the run reads as "this step is offered no tool".
// (An empty list would take a skill away: a step that works by a skill names the
// "shell" and "container_skills" kinds instead.)
const pkgJson = JSON.parse(readFileSync(join(__dirname, "..", "package.json"), "utf8"));
const MODEL_STEPS = Object.entries(oas.$referenced_components).filter(
  ([, c]) => c.component_type === "ApiNode" && /\/api\/llm-bridge$/.test(c.url ?? ""),
);

test("every model step declares a well-formed tool list equal to the tools its text names: here none (red: a model step with no list, a list that holds a tool its text does not name, a duplicate, a blank, a name with a space or a capital)", () => {
  assert.deepEqual(MODEL_STEPS.map(([id]) => id), ["write"]);
  for (const [id, step] of MODEL_STEPS) {
    const cinatra = step.metadata?.cinatra ?? {};
    assert.ok(Object.hasOwn(cinatra, "tools"), `${id} declares metadata.cinatra.tools`);
    const list = cinatra.tools;
    assert.ok(Array.isArray(list), `${id}: the list is a list`);
    for (const name of list) {
      assert.equal(typeof name, "string", `${id}: an entry is text`);
      assert.notEqual(name.trim(), "", `${id}: an entry is not blank`);
      assert.ok(!/\s/.test(name), `${id}: ${name} holds no space`);
      assert.equal(name, name.toLowerCase(), `${id}: ${name} is lower case`);
    }
    assert.equal(new Set(list).size, list.length, `${id}: no name twice`);
    assert.deepEqual(list, [], `${id}: its text names no tool and the package has no skill, so the list is empty`);
  }
});

test("the model step is offered no tool and no skill: an empty list, no toolbox, no skill edge, and no stale note that the toolbox is omitted", () => {
  for (const [id, step] of MODEL_STEPS) {
    assert.deepEqual(step.metadata.cinatra.tools, [], id);
    assert.deepEqual(step.data.toolbox_ids, [], id);
    assert.ok(!/toolbox is declared|default-toolbox/i.test(step.metadata.cinatra.description ?? ""), id);
  }
  assert.deepEqual(pkgJson.cinatra.consumes, []);
  assert.deepEqual(pkgJson.cinatra.toolAccess, []);
  assert.ok(!(pkgJson.cinatra.dependencies ?? []).some((d) => d.kind === "skill"), "the package has no skill edge");
});
