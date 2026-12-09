const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");

// Render a payment panel with its real filtering. Replace only hooks,
// rendering and the bounty context.
const ADMIN = "admin-1";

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
    react: { useState: (initial) => [initial, () => {}], useRef: (initial) => ({ current: initial }), useEffect() {} },
    "react/jsx-runtime": { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) },
    "@/lib/bounty-context": {
      useBounty: () => ({ currentUser: { id: ADMIN }, isLoading: false, payoutRounds: {},
        fetchPayoutRounds: async () => {}, ...context }),
    },
    sonner: { toast: {} },
    "@/components/payments/payout-ui": { zec: (n) => `${n.toFixed(4)} ZEC`, ActivityCard: "ActivityCard" },
    "@/components/nym-sending-indicator": { setNymSending() {} },
  };
  vm.runInNewContext(result.outputText, {
    module, exports: module.exports, console,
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
  // Cards receive their title and bounty list as props rather than as children.
  if (typeof node === "object") {
    return text(node.props?.title) + text(node.props?.children) + (node.props?.bounties ?? []).map((b) => b.title).join(", ");
  }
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

// A payout round that has been decided for the signed-in admin and can be paid now.
function readyRound(...bountyIds) {
  return { id: `round-${bountyIds.join("-")}`, status: "DECIDED", executorId: ADMIN, executableAt: null,
    bountyIds, totalZat: bountyIds.length * 5e7 };
}
const rounds = (...list) => Object.fromEntries(list.map((r) => [r.id, r]));

// The wrong-chain notice; the panels also say "No hidden bounties" when there is none.
const HIDDEN_NOTICE = /\d+ bount(?:y|ies) hidden/;

const EXPORTED = "2026-01-15T12:00:00.000Z";

function adminPanel(bounties, chain = "mainnet", payoutRounds = {}) {
  // unpaidDoneCount is the server's count behind the "Payments Due" header:
  // DONE, unpaid and not exported.
  const unpaidDoneCount = bounties.filter((b) => !b.isPaid && !b.exportedAt).length;
  return render("components/payments/authorize-payment-panel.tsx", "AuthorizePaymentPanel", {
    bounties, payoutRounds, unpaidDoneCount, hasMoreBounties: false, bountiesLoading: false,
    zcashParams: [{ accountName: "Main", chain, isDefault: true }],
  });
}

function teamPanel(teamBounties, chain = "mainnet", payoutRounds = {}) {
  const team = { id: "team-1", name: "Team", wallet: { accountName: "Team", chain } };
  return render("components/payments/teams/authorize-payment-panel.tsx", "TeamAuthorizePaymentPanel", { payoutRounds }, { team, teamBounties });
}

test("Payments Due lists only the bounties its header counts as due", () => {
  const rendered = adminPanel([bounty("due"), bounty("exported", { exportedAt: EXPORTED })], "mainnet",
    rounds(readyRound("due")));
  assert.match(rendered, /Select all \(1\)/);
  assert.ok(rendered.includes("Bounty due"));
  assert.ok(!rendered.includes("Bounty exported"), rendered);
});

test("Payments Due offers an exported bounty in no round-opening list", () => {
  const rendered = adminPanel([bounty("due"), bounty("exported", { exportedAt: EXPORTED })]);
  assert.match(rendered, /Awaiting approval/);
  assert.ok(rendered.includes("Bounty due"), rendered);
  assert.ok(!rendered.includes("Bounty exported"), rendered);
});

test("Payments Due shows nothing to pay when every completed bounty was exported", () => {
  const rendered = adminPanel([bounty("exported", { exportedAt: EXPORTED })]);
  assert.match(rendered, /No bounties ready for payment/);
});

test("Payments Due does not offer to switch wallets to pay an exported bounty", () => {
  const rendered = adminPanel([
    bounty("due", { chain: "TEST" }),
    bounty("exported", { exportedAt: EXPORTED }),
  ], "testnet", rounds(readyRound("due")));
  assert.match(rendered, /Select all \(1\)/);
  assert.doesNotMatch(rendered, HIDDEN_NOTICE);
});

test("the team panel does not list a bounty exported for an off-platform payout", () => {
  const rendered = teamPanel([
    bounty("due", { teamId: "team-1" }),
    bounty("exported", { teamId: "team-1", exportedAt: EXPORTED }),
  ], "mainnet", rounds(readyRound("due")));
  assert.match(rendered, /1 bounty/);
  assert.ok(rendered.includes("Bounty due"), rendered);
  assert.ok(!rendered.includes("Bounty exported"), rendered);
});

test("the team panel does not offer to switch wallets to pay an exported bounty", () => {
  const rendered = teamPanel([
    bounty("due", { teamId: "team-1", chain: "TEST" }),
    bounty("exported", { teamId: "team-1", exportedAt: EXPORTED }),
  ], "testnet", rounds(readyRound("due")));
  assert.doesNotMatch(rendered, HIDDEN_NOTICE);
});

test("the wrong-chain notice still shows for a bounty that has not been exported", () => {
  const stuck = bounty("stuck", { chain: "TEST" });
  assert.match(adminPanel([bounty("due"), stuck], "mainnet", rounds(readyRound("due"))), HIDDEN_NOTICE);
  assert.match(teamPanel([bounty("due", { teamId: "team-1" }), { ...stuck, teamId: "team-1" }], "mainnet",
    rounds(readyRound("due"))), HIDDEN_NOTICE);
});
