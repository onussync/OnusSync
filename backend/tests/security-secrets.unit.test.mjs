import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';

const repoRoot = resolve(process.cwd(), '..');

const SECRET_PATTERNS = [
  { name: 'Google API key', regex: /AIza[0-9A-Za-z_-]{35}/ },
  { name: 'OpenAI/generic sk key', regex: /\bsk-[A-Za-z0-9]{24,}\b/ },
  { name: 'LangSmith API key', regex: /\blsv2_[A-Za-z0-9_]{20,}\b/ },
  { name: 'Private key block', regex: /-----BEGIN (?:RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----/ },
];

const TEXT_EXTENSIONS = /\.(ts|mts|mjs|js|py|json|md|yml|yaml|sql|html|css|sh|example)$/i;

test('tracked repository files contain no committed .env files or real secrets', () => {
  const trackedRaw = execFileSync('git', ['ls-files', '-z'], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  const trackedFiles = trackedRaw.split('\0').filter(Boolean);
  assert.ok(trackedFiles.length > 0, 'Expected tracked Git files');

  const envFiles = trackedFiles.filter((file) => /(^|\/)\.env($|\.(?!example$))/.test(file));
  assert.deepEqual(envFiles, [], `Forbidden .env files tracked in Git: ${envFiles.join(', ')}`);

  const findings = [];
  for (const relPath of trackedFiles) {
    if (!TEXT_EXTENSIONS.test(relPath) || relPath.endsWith('package-lock.json')) {
      continue;
    }
    const content = readFileSync(resolve(repoRoot, relPath), 'utf8');
    for (const pattern of SECRET_PATTERNS) {
      if (pattern.regex.test(content)) {
        findings.push(`${relPath}: matched ${pattern.name}`);
      }
    }
  }

  assert.deepEqual(findings, [], `Potential secrets found in tracked files:\n${findings.join('\n')}`);
});

