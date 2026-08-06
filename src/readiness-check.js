import 'dotenv/config';
import { stat } from 'node:fs/promises';
import { parseEncryptionKey } from './content-analysis.js';
import {
  createDifyClient,
  createDifyWorkflowClient,
} from './dify.js';
import { isStrongSecret } from './security.js';

const results = [];

function record(status, label, detail) {
  results.push({ status, label, detail });
}

function inputNames(value, result = new Set()) {
  if (Array.isArray(value)) {
    for (const item of value) inputNames(item, result);
    return result;
  }
  if (!value || typeof value !== 'object') return result;
  if (typeof value.variable === 'string') result.add(value.variable);
  for (const item of Object.values(value)) inputNames(item, result);
  return result;
}

const [nodeMajor, nodeMinor] = process.versions.node.split('.').map(Number);
record(
  nodeMajor > 22 || (nodeMajor === 22 && nodeMinor >= 13),
  'Node.js runtime',
  `${process.versions.node} (requires 22.13 or newer)`,
);

try {
  const mode = (await stat('.env')).mode & 0o777;
  record(
    mode === 0o600,
    '.env permissions',
    mode === 0o600
      ? 'owner read/write only'
      : `mode ${mode.toString(8)}; run chmod 600 .env`,
  );
} catch {
  record(false, '.env file', 'missing; copy .env.example to .env');
}

const discordToken = String(process.env.DISCORD_TOKEN ?? '');
record(
  Boolean(discordToken && discordToken !== 'your_bot_token'),
  'Discord bot token',
  discordToken && discordToken !== 'your_bot_token' ? 'configured' : 'missing',
);

record(
  isStrongSecret(process.env.DASHBOARD_TOKEN),
  'Dashboard token',
  isStrongSecret(process.env.DASHBOARD_TOKEN)
    ? 'strong secret configured'
    : 'missing, placeholder, or shorter than 32 characters',
);

if (process.env.CONTENT_DISCOVERY_ENABLED === 'true') {
  let validKey = false;
  try {
    validKey = Boolean(parseEncryptionKey(process.env.CONTENT_ANALYSIS_KEY));
  } catch {
    validKey = false;
  }
  record(
    process.env.CONTENT_ANALYSIS_ENABLED === 'true' && validKey,
    'Local topic discovery',
    process.env.CONTENT_ANALYSIS_ENABLED !== 'true'
      ? 'requires CONTENT_ANALYSIS_ENABLED=true'
      : validKey
        ? 'enabled with encrypted temporary queue'
        : 'requires a valid 32-byte CONTENT_ANALYSIS_KEY',
  );
} else {
  record('optional', 'Local topic discovery', 'disabled');
}

if (process.env.CONTENT_REVIEW_ENABLED === 'true') {
  let validKey = false;
  try {
    validKey = Boolean(parseEncryptionKey(process.env.CONTENT_ANALYSIS_KEY));
  } catch {
    validKey = false;
  }
  record(
    process.env.CONTENT_ANALYSIS_ENABLED === 'true' && validKey,
    'Member review evidence',
    process.env.CONTENT_ANALYSIS_ENABLED !== 'true'
      ? 'requires CONTENT_ANALYSIS_ENABLED=true'
      : validKey
        ? 'enabled with encrypted, short-lived, on-demand excerpts'
        : 'requires a valid 32-byte CONTENT_ANALYSIS_KEY',
  );
} else {
  record('optional', 'Member review evidence', 'disabled');
}

if (
  process.env.CONTENT_ANALYSIS_ENABLED === 'true'
  && process.env.CONTENT_AI_ENABLED === 'true'
  && String(process.env.CONTENT_AI_PROVIDER ?? 'openai').toLowerCase() === 'dify'
) {
  const contentWorkflow = createDifyWorkflowClient();
  if (!contentWorkflow.configured) {
    record(
      false,
      'Dify content workflow',
      contentWorkflow.configurationError ?? 'API key or input/output name missing',
    );
  } else {
    try {
      const [info, parameters] = await Promise.all([
        contentWorkflow.getInfo(),
        contentWorkflow.getParameters(),
      ]);
      record(
        info.mode === 'workflow',
        'Dify content workflow app',
        `${info.name ?? 'Unnamed app'} (${info.mode ?? 'unknown mode'})`,
      );
      const names = inputNames(parameters.user_input_form);
      record(
        names.has(contentWorkflow.inputName),
        'Dify content workflow input',
        names.has(contentWorkflow.inputName)
          ? `${contentWorkflow.inputName} is available`
          : `${contentWorkflow.inputName} is missing from the published Workflow inputs`,
      );
    } catch (error) {
      record(false, 'Dify content workflow connection', error.message);
    }
  }
} else {
  record('optional', 'Dify content workflow', 'disabled');
}

const dify = createDifyClient();
if (!dify.enabled) {
  record(
    'optional',
    'Dify integration',
    'disabled; set DIFY_ENABLED=true after the app is published and approved',
  );
} else if (!dify.configured) {
  record(false, 'Dify configuration', dify.configurationError ?? 'API key or input name missing');
} else {
  try {
    const [info, parameters] = await Promise.all([
      dify.getInfo(),
      dify.getParameters(),
    ]);
    const supportedModes = new Set(['chat', 'agent-chat', 'advanced-chat', 'agent']);
    record(
      supportedModes.has(info.mode),
      'Dify app connection',
      `${info.name ?? 'Unnamed app'} (${info.mode ?? 'unknown mode'})`,
    );
    const names = inputNames(parameters.user_input_form);
    record(
      names.has(dify.contextInputName),
      'Dify dashboard context input',
      names.has(dify.contextInputName)
        ? `${dify.contextInputName} is available`
        : `${dify.contextInputName} is missing from the published app inputs`,
    );
  } catch (error) {
    record(false, 'Dify connection', error.message);
  }
}

for (const result of results) {
  const marker = result.status === true ? 'PASS' : result.status === 'optional' ? 'INFO' : 'FAIL';
  console.log(`${marker.padEnd(4)}  ${result.label}: ${result.detail}`);
}

const failures = results.filter((result) => result.status === false);
if (failures.length) {
  console.error(`\nReadiness check failed: ${failures.length} required item${failures.length === 1 ? '' : 's'} need attention.`);
  process.exitCode = 1;
} else {
  console.log('\nPulseboard is ready for the configured features.');
}
