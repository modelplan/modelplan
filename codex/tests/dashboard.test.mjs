import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

// ui/dashboard.js is a browser script that server.mjs inlines into the page: run it as shipped against a
// minimal DOM, outside a host, with a publication request that never answers.
async function dashboard() {
  const elements = new Map();
  const element = () => ({ dataset: {}, hasAttribute: () => false, getBoundingClientRect: () => ({ width: 0 }) });
  const $ = id => elements.get(id) ?? elements.set(id, element()).get(id);
  const context = vm.createContext({
    document: { getElementById: $, documentElement: element(), addEventListener() {} },
    matchMedia: () => ({ matches: false }), addEventListener() {}, innerWidth: 0, fetch: () => new Promise(() => {}),
  });
  context.window = { parent: null, addEventListener() {} };
  context.window.parent = context.window;
  vm.runInContext(await readFile(new URL('../ui/dashboard.js', import.meta.url), 'utf8'), context);
  return { $, context };
}

test('a restricted speed tier names every eligible plan, Pro $200 included', async () => {
  const { $, context } = await dashboard();
  const tier = { id: 'codex-ultrafast', tier: 'ultrafast', label: 'Ultrafast', billing: [], caveats: ['restricted-plans'],
    eligibility: { plans: ['chatgpt-pro-200', 'chatgpt-pro-500', 'enterprise-eligible', 'edu-eligible'] } };
  context.renderSpeed({ id: 'astra' }, [tier], tier, { generation: null });
  assert.match($('speed').innerHTML, /Pro \$200 \/ Pro \$500 \/ Enterprise \/ Edu/);
});
