import { describe, expect, it } from 'vitest';
import { classifyModelError, describeModelError } from '../agents/errors';

const translate = (key: string) => `<${key}>`;

describe('describeModelError', () => {
  it('maps provider failures to actionable messages', () => {
    expect(describeModelError(new Error('401 Incorrect API key provided'), translate)).toBe('<bg_errors_modelAuth>');
    expect(describeModelError(new Error('429 Too Many Requests'), translate)).toBe('<bg_errors_modelRateLimit>');
    expect(describeModelError(new Error('404 The model `gpt-x` does not exist'), translate)).toBe(
      '<bg_errors_modelNotFound>',
    );
    expect(describeModelError(new TypeError('Failed to fetch'), translate)).toBe('<bg_errors_modelUnreachable>');
  });

  it('blames the provider for a 5xx, also when the agent wrapped the error', () => {
    const outage = Object.assign(new Error('The server had an error while processing your request.'), {
      statusCode: 500,
    });
    const wrapped = new Error('Failed to invoke gpt-4o with structured output', { cause: outage });

    expect(describeModelError(outage, translate)).toBe('<bg_errors_modelServer>');
    expect(describeModelError(wrapped, translate)).toBe('<bg_errors_modelServer>');
  });

  it('translates an extension conflict and a 403 after they were classified', () => {
    const conflict = new Error('Cannot access a chrome-extension:// URL of different extension');

    expect(describeModelError(classifyModelError(conflict), translate)).toBe('<bg_errors_extensionConflict>');
    expect(describeModelError(classifyModelError(new Error('Request failed: 403 Forbidden')), translate)).toBe(
      '<bg_errors_modelForbidden>',
    );
  });

  it('keeps unknown errors but drops the LangChain troubleshooting link', () => {
    const error = new Error('Something odd\n\nTroubleshooting URL: https://docs.langchain.com/x/');
    expect(describeModelError(error, translate)).toBe('Something odd');
  });
});

describe('describeModelError scope', () => {
  it('does not blame the model for a page returning 404', () => {
    expect(describeModelError(new Error('Navigation failed: page answered 404'), translate)).toBe(
      'Navigation failed: page answered 404',
    );
  });
});
