/**
 * ModelProvider port — the AI seam.
 *
 * Ships OFF, and off means invisible: no assistant panel, no inline assist buttons, no
 * disabled controls hinting at a feature that does not work. Everything in this product
 * is achievable by hand, and v1 is judged on the manual path.
 *
 * Two conditions must both hold before the assistant appears: the regional flag is on and
 * a model endpoint is configured. A flag alone must never produce a panel that errors on
 * first use.
 */

import { ASSISTANT_ENABLED, MODEL_ENDPOINT, MODEL_DEPLOYMENT } from '../core/env.js';

class ModelProviderBase {
  constructor(name, enabled) {
    this.name = name;
    this.enabled = enabled;
  }
  describe() { return { name: this.name, enabled: this.enabled }; }
}

export class DisabledModelProvider extends ModelProviderBase {
  constructor(reason) {
    super('disabled', false);
    this.reason = reason;
  }

  async complete() {
    throw new Error('The assistant is not available.');
  }

  describe() {
    return {
      name: this.name,
      enabled: false,
      seam: 'model',
      state: 'off',
      reason: this.reason,
      copyKey: 'seam.aiOff',
    };
  }
}

/**
 * Azure AI Foundry adapter. Endpoint and deployment names arrive as environment
 * variables set by the platform — never client IDs, never anything identity-shaped, and
 * never checked into source.
 */
export class FoundryModelProvider extends ModelProviderBase {
  constructor({ endpoint, deployment }) {
    super('foundry', true);
    this.endpoint = endpoint;
    this.deployment = deployment;
  }

  async complete() {
    throw new Error(
      'The Foundry adapter is wired but not implemented. Implement complete() against ' +
      'the provisioned deployment before turning assistant.enabled on.'
    );
  }

  describe() {
    return { name: this.name, enabled: true, seam: 'model', state: 'configured', deployment: this.deployment };
  }
}

export function createModelProvider() {
  if (!ASSISTANT_ENABLED) {
    return new DisabledModelProvider('The assistant flag is off for this region.');
  }
  if (!MODEL_ENDPOINT || !MODEL_DEPLOYMENT) {
    return new DisabledModelProvider(
      'No model endpoint is provisioned, so the assistant stays off even though the flag is on.'
    );
  }
  return new FoundryModelProvider({ endpoint: MODEL_ENDPOINT, deployment: MODEL_DEPLOYMENT });
}
