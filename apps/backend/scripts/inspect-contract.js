#!/usr/bin/env node
// Rebuilds the Orbit Soroban contract ABI (#159, #416) from the interface spec that
// soroban-sdk embeds in the compiled WASM, so the TypeScript SDK always matches the
// contract source.
//
//   node scripts/inspect-contract.js [--wasm path/to/orbit_contract.wasm]
//
// Fails when the WASM is missing: CI relies on this to detect a stale ABI. The output
// holds nothing that depends on the compiler build (such as a WASM hash), so the same
// contract source always gives the same file.
//
// Run `npm run generate:contract-sdk` afterwards to emit packages/contract-sdk.
const fs = require('fs');
const path = require('path');
const { contract } = require('@stellar/stellar-sdk');

const ROOT = path.resolve(__dirname, '../../..');
const CONTRACT_DIR = path.resolve(ROOT, 'contracts/soroban');
const DEFAULT_WASM = path.resolve(CONTRACT_DIR, 'target/wasm32v1-none/release/orbit_contract.wasm');
const ABI_PATH = path.resolve(__dirname, '../abi/orbit_soroban.abi.json');

const readArgs = () => {
    const index = process.argv.indexOf('--wasm');
    return { wasmPath: index >= 0 ? path.resolve(process.argv[index + 1]) : DEFAULT_WASM };
};

const SCALARS = {
    scSpecTypeAddress: 'address',
    scSpecTypeBool: 'bool',
    scSpecTypeBytes: 'bytes',
    scSpecTypeI128: 'i128',
    scSpecTypeString: 'string',
    scSpecTypeSymbol: 'symbol',
    scSpecTypeU32: 'u32',
    scSpecTypeU64: 'u64',
    scSpecTypeVoid: 'void',
};

const typeName = (type) => {
    if (SCALARS[type.type]) return SCALARS[type.type];
    switch (type.type) {
        case 'scSpecTypeBytesN': return `bytes<${type.bytesN.n}>`;
        case 'scSpecTypeVec': return `vec<${typeName(type.vec.elementType)}>`;
        case 'scSpecTypeOption': return `option<${typeName(type.option.valueType)}>`;
        case 'scSpecTypeTuple': return `tuple<${type.tuple.valueTypes.map(typeName).join(',')}>`;
        // The host returns the Ok value; an Err surfaces as a failed invocation.
        case 'scSpecTypeResult': return typeName(type.result.okType);
        case 'scSpecTypeUdt': return String(type.udt.name);
        default: throw new Error(`Unsupported contract type: ${type.type}`);
    }
};

const toField = ({ name, type }) => ({ name: String(name), type: typeName(type) });
const byName = (a, b) => (a.name < b.name ? -1 : 1);

// ponytail: the spec does not say whether a function writes, so this relies on the
// contract's get_/is_ naming. Annotate here if a getter ever needs to mutate.
const isMutating = (name) => !/^(get|is)_/.test(name);

const buildAbi = (wasm, sorobanSdk) => {
    const spec = contract.Spec.fromWasm(wasm);
    const structDefs = new Map();
    const unionNames = new Set();
    for (const entry of spec.entries) {
        if (entry.type === 'scSpecEntryUdtStructV0') structDefs.set(String(entry.udtStructV0.name), entry.udtStructV0);
        if (entry.type === 'scSpecEntryUdtUnionV0') unionNames.add(String(entry.udtUnionV0.name));
    }

    const functions = spec.funcs().map((fn) => {
        const output = fn.outputs.length > 0 ? typeName(fn.outputs[0]) : 'void';
        return {
            name: String(fn.name),
            mutating: isMutating(String(fn.name)),
            inputs: fn.inputs.map(toField),
            output: output === 'void' ? null : { type: output },
        };
    }).sort(byName);

    // Keep only the types callers can see; the rest describe contract storage.
    const structs = {};
    const unions = new Set();
    const visit = (type) => {
        for (const name of type.match(/[A-Z]\w*/g) ?? []) {
            if (unionNames.has(name)) unions.add(name);
            else if (structDefs.has(name)) {
                if (structs[name]) continue;
                // Spec fields are already in the sorted order the host requires of map keys.
                structs[name] = { fields: structDefs.get(name).fields.map(toField) };
                structs[name].fields.forEach((field) => visit(field.type));
            } else throw new Error(`Unsupported contract type: ${name}`);
        }
    };
    for (const fn of functions) {
        fn.inputs.forEach((input) => visit(input.type));
        if (fn.output) visit(fn.output.type);
    }

    return {
        contract: 'orbit_soroban',
        wasm: path.relative(ROOT, DEFAULT_WASM),
        generatedBy: 'apps/backend/scripts/inspect-contract.js',
        sorobanSdk,
        structs: Object.fromEntries(Object.entries(structs).sort(([a], [b]) => (a < b ? -1 : 1))),
        unions: [...unions].sort(),
        functions,
    };
};

const readSorobanSdkVersion = () =>
    fs.readFileSync(path.join(CONTRACT_DIR, 'Cargo.toml'), 'utf8').match(/^soroban-sdk\s*=\s*"([^"]+)"/m)[1];

const main = () => {
    const { wasmPath } = readArgs();
    if (!fs.existsSync(wasmPath)) {
        console.error(`[inspect-contract] WASM not found at ${wasmPath}.`);
        console.error('[inspect-contract] Build it first: cd contracts/soroban && cargo build --locked --target wasm32v1-none --release');
        process.exitCode = 1;
        return;
    }

    const abi = buildAbi(fs.readFileSync(wasmPath), readSorobanSdkVersion());
    fs.writeFileSync(ABI_PATH, JSON.stringify(abi, null, 2) + '\n');
    console.log(`[inspect-contract] Wrote ${path.relative(ROOT, ABI_PATH)} (${abi.functions.length} functions, ${Object.keys(abi.structs).length} structs).`);
};

if (require.main === module) main();

module.exports = { buildAbi, DEFAULT_WASM, ABI_PATH };
