import { fail } from './store.mjs';

const selectionOnly = value => ({ provider: value?.provider ?? '', model: value?.model ?? '', ...(value?.reasoningEffort ? { reasoningEffort: value.reasoningEffort } : {}) });

export function modelSelection(ctx, settings) {
  const override = settings.provider || settings.model;
  const value = selectionOnly(override ? settings : ctx.agentDefaultModel?.currentSelection());
  if (!value.provider || !value.model) fail('configuration', override ? '所选模型配置不完整，请重新选择模型' : '平台尚未设置默认模型，请在 DSH 主会话中选择模型');
  return value;
}

export async function modelDirectory(ctx) {
  // Use the very same catalog as the host chat, never credential/config documents.
  const catalog = await ctx.sessionController.modelCatalog();
  return {
    default: selectionOnly(catalog.default),
    groups: catalog.groups.map(p => ({ id: p.id, name: p.name, models: p.models.map(m => ({
      id: m.id, name: m.name,
      ...(m.reasoning ? { reasoning: { defaultEffort: m.reasoning.defaultEffort, efforts: m.reasoning.efforts.map(e => ({ id: e.id, name: e.name })) } } : {}),
    })) })),
    failures: catalog.failures.map(p => ({ id: p.id, name: p.name })),
  };
}
