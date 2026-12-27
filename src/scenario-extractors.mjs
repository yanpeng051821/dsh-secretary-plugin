import { AsyncLocalStorage } from 'node:async_hooks';

// Pluggable scenario extraction rules. The engine uses only the generic
// profile by default; domain packs (e.g. Kafka/OMB log echoes) register a
// profile and are selected explicitly by the host.
const profiles = new Map();

export const genericProfile = Object.freeze({
  id: 'generic',
  // Receipt classes that are meaningful for any tool-using session.
  receiptHint(text) {
    if (/未返回可核对|调用无输出|(?:no|empty) output/iu.test(text)) return 'no-output';
    if (/(?:配置|参数).{0,12}(?:回执|读回|生效值)|(?:readback|effective config)/iu.test(text)) return 'config-readback';
    if (/(?:监控|启动|性能)采样|\b(?:qps|throughput|latency|metrics)\b/iu.test(text)) return 'sample';
    return null;
  },
  // Structured launch/echo blocks (clock + JSON pairs). None by default.
  runtimeGroups() { return []; },
  conditionHints: Object.freeze([
    /保持|照旧|沿用|延用|仍然|不变|不动|一样|相同|一致|别动|维持|如故|不再|照搬|其余|除外|保留|照着|照常|as before|unchanged/iu,
    /依次|逐[一项个步]|一个个|分别|分批|轮流|同时|并行|等.+再|先.+[再后才]|之后才|之前先|优先|前提|直到|以后再|before|after|one by one/iu,
    /只有|才[可以能]|必须|只能|只[用要能做改留在]|仅|不可|不要|不用|别[再停用]|不许|不超过|至少|至多|上限|下限|前提|除非|禁止|切勿|must|only|unless/iu,
    /改[为用成到回]|换[为成回]|退回|撤销|取消|恢复|更正|搞错|记错|有误|作废|以.+为准|重新|还是用|instead|revert/iu,
  ]),
});

profiles.set(genericProfile.id, genericProfile);
export function registerScenarioProfile(profile) {
  if (!profile?.id || typeof profile.receiptHint !== 'function' || typeof profile.runtimeGroups !== 'function') {
    throw Error('invalid scenario profile');
  }
  profiles.set(profile.id, profile);
  return profile;
}
let activeId = genericProfile.id;
const local = new AsyncLocalStorage();
export function selectScenario(id) {
  if (!profiles.has(id)) throw Error('unknown scenario profile ' + id);
  activeId = id;
}
// A run-local profile keeps concurrent secretaries from overwriting each other.
// selectScenario remains the process-wide default for single-run experiments.
export function withScenario(id, fn) {
  const profile = profiles.get(id);
  if (!profile) throw Error('unknown scenario profile ' + id);
  return local.run(profile, fn);
}
export function scenarioProfile() { return local.getStore() ?? profiles.get(activeId) ?? genericProfile; }
