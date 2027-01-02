import { parser } from "@lezer/javascript";

type Node = ReturnType<typeof parser.parse>["topNode"];
type Binding = { node: Node; kind: "block" | "other" | "hook" | "react" | "sdk"; argument?: number };
type Scope = { parent?: Scope; fn?: Scope; binds: Map<string, Binding> };
type HookCall = { node: Node; scope: Scope };
const functions = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunction", "MethodDeclaration"]);
const forSpecs = new Set(["ForSpec", "ForInSpec", "ForOfSpec"]);
const blocks = new Set(["Block", "ForStatement", "SwitchBody", "CatchClause", "ClassDeclaration", "ClassExpression"]);
const patterns = new Set(["ArrayPattern", "ObjectPattern", "PatternProperty"]);
const reactHooks = new Set(["useEffect", "useLayoutEffect", "useMemo", "useCallback"]);
const sdkWeb = "@earendil-works/pi-roam/v1/web";
const jsParser = parser.configure({ strict: true });

function childScope(parent?: Scope, ownFunction = false): Scope {
	const scope: Scope = { parent, fn: parent?.fn, binds: new Map() };
	if (ownFunction) scope.fn = scope;
	return scope;
}
function lookup(scope: Scope | undefined, name: string): Binding | undefined {
	for (; scope; scope = scope.parent) {
		const bind = scope.binds.get(name);
		if (bind) return bind;
	}
	return undefined;
}

export function javascriptTranspiler(loader: "ts" | "tsx") {
	return new Bun.Transpiler({
		loader,
		trimUnusedImports: false,
		treeShaking: false,
		minifyWhitespace: true,
	});
}

function ungroup(node: Node | null): Node | null {
	while (node?.name === "ParenthesizedExpression") {
		let inner = node.firstChild?.nextSibling ?? null;
		while (inner?.name === "LineComment" || inner?.name === "BlockComment") inner = inner.nextSibling;
		node = inner;
	}
	return node;
}

// Bun's TSX transform preserves lexical declarations and aliases here; its generated offsets are not source locations.
export function findHookTdz(js: string): { hook: string; name: string }[] {
	const root = jsParser.parse(js).topNode;
	const calls: HookCall[] = [];
	const src = (node: Node) => js.slice(node.from, node.to);
	function bind(scope: Scope, node: Node, kind: Binding["kind"], argument?: number) {
		scope.binds.set(src(node), { node, kind, argument });
	}
	function bindingName(scope: Scope, node: Node, kind: Binding["kind"]) {
		if (node.name === "VariableDefinition") bind(scope, node, kind);
		if (!patterns.has(node.name)) return;
		for (let each = node.firstChild; each; each = each.nextSibling) bindingName(scope, each, kind);
	}
	function bindingList(scope: Scope, container: Node, kind: Binding["kind"]) {
		for (let each = container.firstChild; each; each = each.nextSibling) bindingName(scope, each, kind);
	}
	function imported(scope: Scope, node: Node) {
		const module = node.getChild("String");
		if (!module) return;
		const name = src(module).slice(1, -1);
		const group = node.getChild("ImportGroup");
		if (group) {
			for (let each = group.firstChild; each; each = each.nextSibling) {
				if (each.name !== "VariableDefinition") continue;
				const original = each.prevSibling?.name === "as" ? each.prevSibling.prevSibling : each;
				const id = original && src(original);
				const argument = !id
					? undefined
					: name === "react" && reactHooks.has(id)
						? 1
						: name === sdkWeb && id === "useMakeState"
							? 2
							: undefined;
				bind(scope, each, argument === undefined ? "other" : "hook", argument);
			}
		}
		const star = node.getChild("Star");
		for (const each of node.getChildren("VariableDefinition")) {
			const ns = name === "react" ? "react" : name === sdkWeb && star && each.from > star.from ? "sdk" : "other";
			bind(scope, each, ns);
		}
	}
	function walk(node: Node, scope: Scope) {
		if (node.name === "ImportDeclaration") {
			imported(scope, node);
			return;
		}
		if (node.name === "FunctionDeclaration" || node.name === "ClassDeclaration") {
			const name = node.getChild("VariableDefinition");
			if (name) bind(scope, name, "other");
		}
		const isMethod = (node.name === "Property" || node.name === "MethodDeclaration") && !!node.getChild("ParamList");
		if (isMethod) {
			const fn = childScope(scope, true);
			for (let each = node.firstChild; each; each = each.nextSibling) {
				if (each.name === "ParamList") bindingList(fn, each, "other");
				walk(each, each.name === "ParamList" || each.name === "Block" ? fn : scope);
			}
			return;
		}
		if (functions.has(node.name)) {
			scope = childScope(scope, true);
			const params = node.getChild("ParamList");
			if (params) bindingList(scope, params, "other");
			const name = node.getChild("VariableDefinition");
			if (name) bind(scope, name, "other");
		} else if (blocks.has(node.name)) {
			scope = childScope(scope);
			if (node.name !== "Block" && node.name !== "ForStatement" && node.name !== "SwitchBody")
				bindingList(scope, node, "other");
		}
		const isFor = forSpecs.has(node.name);
		if (node.name === "VariableDeclaration" || isFor) {
			if (node.getChild("const") || node.getChild("let")) {
				// With for-of/in the binding is the pattern directly after the declaration keyword.
				if (node.name === "ForInSpec" || node.name === "ForOfSpec") {
					const name = (node.getChild("const") ?? node.getChild("let"))?.nextSibling;
					if (name) bindingName(scope, name, "block");
				} else bindingList(scope, node, "block");
			} else if (node.getChild("var")) bindingList(scope.fn ?? scope, node, "other");
		}
		if (node.name === "CallExpression" && scope.fn) calls.push({ node, scope });
		for (let each = node.firstChild; each; each = each.nextSibling) walk(each, scope);
	}
	walk(root, childScope());
	const findings: { hook: string; name: string }[] = [];
	for (const { node, scope } of calls) {
		const callee = ungroup(node.firstChild);
		if (!callee) continue;
		let argument: number | undefined;
		if (callee.name === "VariableName") {
			argument = lookup(scope, src(callee))?.argument;
		} else if (callee.name === "MemberExpression") {
			const receiver = ungroup(callee.firstChild);
			const property = callee.getChild("PropertyName") ?? callee.getChild("String");
			if (receiver?.name !== "VariableName" || !property) continue;
			const ns = lookup(scope, src(receiver))?.kind;
			const id = property.name === "String" ? src(property).slice(1, -1) : src(property);
			argument = ns === "react" && reactHooks.has(id) ? 1 : ns === "sdk" && id === "useMakeState" ? 2 : undefined;
		}
		if (argument === undefined) continue;
		const args = node.getChild("ArgList");
		if (!args) continue;
		let at = 0;
		let deps: Node | null = args.firstChild;
		for (; deps; deps = deps.nextSibling) {
			if (deps.name === ",") at++;
			else if (at === argument && deps.name !== "LineComment" && deps.name !== "BlockComment") break;
		}
		deps = ungroup(deps);
		if (deps?.name !== "ArrayExpression") continue;
		const names = new Set<string>();
		function read(current: Node) {
			if (functions.has(current.name) || current.name === "ClassExpression") return;
			if (
				current.name === "VariableName" ||
				(current.name === "PropertyDefinition" &&
					current.parent?.name === "Property" &&
					!current.parent.getChild(":") &&
					!current.parent.getChild("ParamList"))
			) {
				const name = src(current);
				const binding = lookup(scope, name);
				for (let search: Scope | undefined = scope; search?.fn === scope.fn && search; search = search.parent) {
					if (search.binds.get(name) !== binding) continue;
					if (binding?.kind === "block" && binding.node.from > current.from) names.add(name);
					break;
				}
			}
			const method = current.name === "Property" && current.getChild("ParamList");
			for (let each = current.firstChild; each; each = each.nextSibling) {
				if (method && (each.name === "ParamList" || each.name === "Block")) continue;
				read(each);
			}
		}
		read(deps);
		for (const name of names) findings.push({ hook: src(callee), name });
	}
	return findings;
}
