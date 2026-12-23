'use strict';

// Suggestions mirrored from the bundled model catalog of Codex CLI 0.179.0.
// Taoix accepts any model id; these only power the picker and effort hints.
const MODELS = [
  { id: 'gpt-6.3-astra', name: 'GPT-6.3-Astra', efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'], defaultEffort: 'low', contextWindow: 272000 },
  { id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol', efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], defaultEffort: 'low', contextWindow: 500000 },
  { id: 'gpt-6.2-astra', name: 'GPT-6.2-Astra', efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], defaultEffort: 'low', contextWindow: 272000 },
  { id: 'gpt-6-astra', name: 'GPT-6-Astra', efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], defaultEffort: 'low', contextWindow: 272000 },
  { id: 'gpt-6.1-sol', name: 'GPT-6.1-Sol', efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], defaultEffort: 'low', contextWindow: 500000 },
  { id: 'gpt-6.1-terra', name: 'GPT-6.1 Terra', efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], defaultEffort: 'low', contextWindow: 500000 },
  { id: 'gpt-6-sol', name: 'GPT-6-Sol', efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], defaultEffort: 'medium', contextWindow: 272000 },
  { id: 'gpt-6-luna', name: 'GPT-6-Luna', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: 'medium', contextWindow: 272000 },
  { id: 'gpt-5.6-sol', name: 'GPT-5.6-Sol', efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], defaultEffort: 'low', contextWindow: 272000 },
  { id: 'gpt-5.6-terra', name: 'GPT-5.6-Terra', efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], defaultEffort: 'medium', contextWindow: 272000 },
  { id: 'gpt-5.6-luna', name: 'GPT-5.6-Luna', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: 'medium', contextWindow: 272000 },
  { id: 'gpt-5.5', name: 'GPT-5.5', efforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'medium', contextWindow: 272000 },
];

const EFFORT_ORDER = ['none', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'];

function modelInfo(id) {
  return MODELS.find((model) => model.id === id) || null;
}

function effortsFor(id) {
  return modelInfo(id)?.efforts || ['none', 'low', 'medium', 'high', 'xhigh'];
}

module.exports = { MODELS, EFFORT_ORDER, modelInfo, effortsFor };
