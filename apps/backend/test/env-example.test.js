import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Same check as the one in CONTRIBUTING / #424:
// every process.env.X read by apps/backend/*.js must be listed in .env.example.
const backendDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const envReads = () => {
    const names = new Set();
    for (const file of fs.readdirSync(backendDir).filter((f) => f.endsWith('.js'))) {
        const source = fs.readFileSync(path.join(backendDir, file), 'utf8');
        for (const [, name] of source.matchAll(/process\.env\.([A-Z0-9_]+)/g)) names.add(name);
    }
    return names;
};

const exampleKeys = () => {
    const text = fs.readFileSync(path.join(backendDir, '.env.example'), 'utf8');
    return new Set([...text.matchAll(/^([A-Z0-9_]+)=/gm)].map(([, name]) => name));
};

describe('.env.example', () => {
    it('lists every environment variable the backend reads', () => {
        const documented = exampleKeys();
        const missing = [...envReads()].filter((name) => !documented.has(name)).sort();
        expect(missing).toEqual([]);
    });

    it('lists each variable once', () => {
        const text = fs.readFileSync(path.join(backendDir, '.env.example'), 'utf8');
        const keys = [...text.matchAll(/^([A-Z0-9_]+)=/gm)].map(([, name]) => name);
        expect(keys.length).toBe(new Set(keys).size);
    });

    it('keeps secrets empty', () => {
        const text = fs.readFileSync(path.join(backendDir, '.env.example'), 'utf8');
        const secretish = /(SECRET|_KEY|TOKEN|PASSWORD)$/;
        const filled = [...text.matchAll(/^([A-Z0-9_]+)=(.+)$/gm)]
            .filter(([, name, value]) => secretish.test(name) && value.trim() !== '')
            .map(([, name]) => name);
        expect(filled).toEqual([]);
    });
});
