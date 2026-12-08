const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");

// Render a payment panel with its real filtering. Replace only hooks,
// rendering and the bounty context. Effects run once, so the panel asks
// fetchPayoutRounds for exactly the bounties it treats as payable.
function render(file, exportName, context, props = {}) {
  const components = new Proxy({}, { get: (_, name) => name });
  const filename = path.resolve(__dirname, "..", file);
  const result = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    fileName: filename,
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
    reportDiagnostics: true,
  });
  assert.deepEqual(result.diagnostics, []);
  const module = { exports: {} };
  const dependencies = {
    react: {
      useState: (initial) => [initial, () => {}],
      useRef: (initial) => ({ current: initial }),
      useEffect: (effect) => { effect(); },
    },
    "react/jsx-runtime": { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) },
    "@/lib/bounty-context": { useBounty: () => context },
    sonner: { toast: {} },
    "@/components/nym-sending-indicator": { setNymSending() {} },
  };
  vm.runInNewContext(result.outputText, {
    module, exports: module.exports, console, setInterval() {}, clearInterval() {},
    require(id) {
      if (Object.hasOwn(dependencies, id)) return dependencies[id];
      if (id.startsWith("@/components/") || id === "lucide-react") return components;
      throw new Error(`Unexpected dependency: ${id}`);
    },
  }, { filename });
  return text(module.exports[exportName](props));
}

function text(node) {
  if (Array.isArray(node)) return node.map(text).join("");
  if (!node || typeof node === "boolean") return "";
  if (typeof node === "object") return text(node.props?.children);
  return String(node);
}

function bounty(id, fields = {}) {
  return {
    id, title: `Bounty ${id}`, teamId: null, chain: "MAIN", bountyAmount: 0.5,
    status: "DONE", isApproved: true, isPaid: false, paymentInFlight: false, exportedAt: null,
    assigneeUser: { id: "hunter", name: "Hunter", UA_address: "u1hunter" },
    ...fields,
  };
}

const EXPORTED = "2026-01-15T12:00:00.000Z";

// The context the panels need to request payout rounds; records each request.
function roundsContext(requested) {
  return {
    isLoading: false, currentUser: { id: "payer" }, payoutRounds: {},
    fetchPayoutRounds: async (ids) => { requested.push([...ids]); },
  };
}

function adminPanel(bounties, chain = "mainnet") {
  // unpaidDoneCount is the server's count behind the "Payments Due" header:
  // DONE, unpaid and not exported.
  const unpaidDoneCount = bounties.filter((b) => !b.isPaid && !b.exportedAt).length;
  const requested = [];
  const rendered = render("components/payments/authorize-payment-panel.tsx", "AuthorizePaymentPanel", {
    bounties, unpaidDoneCount, hasMoreBounties: false, bountiesLoading: false,
    zcashParams: [{ accountName: "Main", chain, isDefault: true }], ...roundsContext(requested),
  });
  return { rendered, requested };
}

function teamPanel(teamBounties, chain = "mainnet") {
  const team = { id: "team-1", name: "Team", wallet: { accountName: "Team", chain } };
  const requested = [];
  const rendered = render("components/payments/teams/authorize-payment-panel.tsx", "TeamAuthorizePaymentPanel",
    roundsContext(requested), { team, teamBounties });
  return { rendered, requested };
}

test("Payments Due lists only the bounties its header counts as due", () => {
  const { requested } = adminPanel([bounty("due"), bounty("exported", { exportedAt: EXPORTED })]);
  assert.deepEqual(requested, [["due"]]);
});

test("Payments Due shows nothing to pay when every completed bounty was exported", () => {
  const { rendered, requested } = adminPanel([bounty("exported", { exportedAt: EXPORTED })]);
  assert.match(rendered, /No bounties ready for payment/);
  assert.deepEqual(requested, []);
});

test("Payments Due does not offer to switch wallets to pay an exported bounty", () => {
  const { rendered, requested } = adminPanel([
    bounty("due", { chain: "TEST" }),
    bounty("exported", { exportedAt: EXPORTED }),
  ], "testnet");
  assert.deepEqual(requested, [["due"]]);
  assert.ok(!rendered.includes("hidden"), rendered);
});

test("the team panel does not list a bounty exported for an off-platform payout", () => {
  const { requested } = teamPanel([
    bounty("due", { teamId: "team-1" }),
    bounty("exported", { teamId: "team-1", exportedAt: EXPORTED }),
  ]);
  assert.deepEqual(requested, [["due"]]);
});

test("the team panel does not offer to switch wallets to pay an exported bounty", () => {
  const { rendered, requested } = teamPanel([
    bounty("due", { teamId: "team-1", chain: "TEST" }),
    bounty("exported", { teamId: "team-1", exportedAt: EXPORTED }),
  ], "testnet");
  assert.deepEqual(requested, [["due"]]);
  // The "N hidden" heading is a card title prop; its body text is the signal.
  assert.match(rendered, /All completed bounties match the wallet's chain/);
});
