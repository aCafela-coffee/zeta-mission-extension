import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

const CANARY_KEY = 'AIzaSyCANARY_FAKE_KEY_DO_NOT_LEAK_9876543210';
const OUTPUT_DIR = path.resolve(process.cwd(), '.output/chrome-mv3');

function walkFiles(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full));
    } else {
      results.push(full);
    }
  }
  return results;
}

console.log('1. Running production build with canary fake key env vars...');
execSync('./node_modules/.bin/wxt build', {
  stdio: 'inherit',
  env: {
    ...process.env,
    GEMINI_API_KEY: CANARY_KEY,
    WXT_GEMINI_API_KEY: CANARY_KEY,
    VITE_GEMINI_API_KEY: CANARY_KEY,
  },
});

if (!fs.existsSync(OUTPUT_DIR)) {
  console.error('FAIL: .output/chrome-mv3 does not exist');
  process.exit(1);
}

console.log('2. Scanning .output/chrome-mv3 for key leakage...');
const files = walkFiles(OUTPUT_DIR);
const violations = [];
const secretPatterns = [
  { name: 'CANARY_KEY', re: new RegExp(CANARY_KEY) },
  { name: 'GOOGLE_API_KEY_LITERAL', re: /AIza[0-9A-Za-z\-_]{20,}/ },
  { name: 'GEMINI_API_KEY_ENV_REF', re: /GEMINI_API_KEY/ },
];

for (const file of files) {
  const rel = path.relative(OUTPUT_DIR, file);
  const content = fs.readFileSync(file, 'utf8');
  for (const pat of secretPatterns) {
    if (pat.re.test(content)) {
      violations.push(`${rel}: matched ${pat.name}`);
    }
  }
}

console.log('3. Validating manifest.json permissions...');
const manifestPath = path.join(OUTPUT_DIR, 'manifest.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const permissions = manifest.permissions ?? [];
const hostPermissions = manifest.host_permissions ?? [];

if (permissions.length !== 1 || permissions[0] !== 'storage') {
  violations.push(`manifest.json unexpected permissions: ${JSON.stringify(permissions)}`);
}
for (const hp of hostPermissions) {
  if (hp.includes('127.0.0.1') || hp.includes('localhost') || hp.includes('<all_urls>')) {
    violations.push(`manifest.json forbidden host_permission in production: ${hp}`);
  }
}

if (violations.length > 0) {
  console.error('FAIL: Bundle security checks failed:');
  for (const v of violations) console.error(' -', v);
  process.exit(1);
}

console.log(`PASS: Scanned ${files.length} files in .output/chrome-mv3. 0 secret leaks, minimal manifest verified.`);
