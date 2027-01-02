import assert from "node:assert/strict";
import { it } from "node:test";
import { installerCommand, slugNamespaceLabel, suggestedNamespaceLabel, validNamespaceLabel } from "../setup.ts";

it("validates namespace labels to the installer rules", () => {
	for (const label of ["a", "0", "lab-pi", "a1-b2", "x".repeat(32), "default"])
		assert.ok(validNamespaceLabel(label), label);
	for (const label of ["", "-lab", "lab-", "Lab", "lab_pi", "lab pi", "lab.pi", "x".repeat(33), "current", "previous"])
		assert.ok(!validNamespaceLabel(label), label);
});

it("slugs an instance display name into a label", () => {
	assert.equal(slugNamespaceLabel("Lab Pi"), "lab-pi");
	assert.equal(slugNamespaceLabel("  Rui's Pi!! "), "rui-s-pi");
	assert.equal(slugNamespaceLabel("São Paulo Pi"), "sao-paulo-pi");
	assert.equal(slugNamespaceLabel("---"), undefined);
	assert.equal(slugNamespaceLabel(""), undefined);
	assert.equal(slugNamespaceLabel(undefined), undefined);
	assert.equal(slugNamespaceLabel("Current"), undefined);
	assert.equal(slugNamespaceLabel("a".repeat(40)), "a".repeat(32));
	assert.equal(slugNamespaceLabel(`${"a".repeat(31)} b`), "a".repeat(31));
});

it("suggests the display-name slug, else the parent endpoint ID prefix", () => {
	const parent = "a1b2c3d4e5f6".padEnd(64, "0");
	assert.equal(suggestedNamespaceLabel("Lab Pi", parent), "lab-pi");
	assert.equal(suggestedNamespaceLabel(undefined, parent), "a1b2c3d4");
	assert.equal(suggestedNamespaceLabel("!!!", parent), "a1b2c3d4");
	assert.equal(suggestedNamespaceLabel(undefined, ""), "");
	assert.equal(suggestedNamespaceLabel(undefined, "not-hex!"), "");
});

it("carries the label in the installer command alongside the account", () => {
	assert.equal(installerCommand(""), "sh ./install.sh");
	assert.equal(installerCommand("pi-hydra"), "sh ./install.sh");
	assert.equal(installerCommand("", "lab-pi"), "sh ./install.sh --name lab-pi");
	assert.equal(installerCommand("me", "lab-pi"), "sh ./install.sh --user me --name lab-pi");
	assert.equal(installerCommand("me"), "sh ./install.sh --user me");
});
