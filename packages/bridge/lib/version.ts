// The bridge version, read from package.json so a release bump (update_version.sh) is its only source.
// A leaf module, so the CLI and the MCP server can both read it without importing each other.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Compiled to dist/lib/version.js; the package root is two levels up (package.json ships in every install).
const packageJson = JSON.parse(readFileSync(join(__dirname, '..', '..', 'package.json'), 'utf8')) as { version: string };

export const PACKAGE_VERSION: string = packageJson.version;
