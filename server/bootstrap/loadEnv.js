import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..', '..');

function parseEnvFile(filePath) {
  if (!fs.existsSync(filePath)) {return;}
  const content = fs.readFileSync(filePath, 'utf8');
  content.split('\n').forEach((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) {return;}
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex <= 0) {return;}
    const key = trimmed.slice(0, eqIndex).trim();
    const value = trimmed.slice(eqIndex + 1).trim().replace(/^["']|["']$/g, '');
    if (!process.env[key]) {
      process.env[key] = value;
    }
  });
}

/** 依次加载根目录 .env 与 server/.env，已存在的环境变量优先级更高 */
export function loadServerEnv() {
  parseEnvFile(path.join(ROOT_DIR, '.env'));
  parseEnvFile(path.join(ROOT_DIR, 'server', '.env'));
}
