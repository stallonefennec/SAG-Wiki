#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyUpdate } from './verify-update.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '..');

function parseArgs(argv) {
  const args = {
    version: '',
    windows: '',
    notes: '',
    host: 'cc',
    remoteDir: '/var/www/html/sag-wiki/updates',
    baseUrl: 'https://luckymiya.cc/sag-wiki/updates',
    output: '',
    dryRun: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === '--dry-run') {
      args.dryRun = true;
      continue;
    }
    const next = argv[i + 1];
    if (flag === '--version') {
      args.version = next ?? '';
      i += 1;
    } else if (flag === '--windows') {
      args.windows = next ?? '';
      i += 1;
    } else if (flag === '--notes') {
      args.notes = next ?? '';
      i += 1;
    } else if (flag === '--host') {
      args.host = next ?? '';
      i += 1;
    } else if (flag === '--remote-dir') {
      args.remoteDir = next ?? '';
      i += 1;
    } else if (flag === '--base-url') {
      args.baseUrl = next ?? '';
      i += 1;
    } else if (flag === '--output') {
      args.output = next ?? '';
      i += 1;
    } else if (flag === '--help' || flag === '-h') {
      printUsage();
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${flag}`);
    }
  }
  return args;
}

function printUsage() {
  console.log([
    'Usage: node scripts/publish-vps-update.mjs --version <x.y.z> --windows <setup.exe> [options]',
    '',
    'Options:',
    '  --version <x.y.z>        Release version (required)',
    '  --windows <path>         Path to Windows NSIS setup.exe (required)',
    '  --notes <text|path>      Release notes string or path to a file (optional)',
    '  --host <ssh-host>        SSH host alias (default: cc)',
    '  --remote-dir <path>      Remote updates directory (default: /var/www/html/sag-wiki/updates)',
    '  --base-url <url>         Public base URL (default: https://luckymiya.cc/sag-wiki/updates)',
    '  --output <dir>           Local staging directory (default: releases/<version>/vps-updates)',
    '  --dry-run                Sign, verify, and generate latest-v2.json locally without uploading',
  ].join('\n'));
}

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function resolveNotes(notesArg) {
  if (!notesArg) return '';
  const candidate = resolve(notesArg);
  if (existsSync(candidate) && statSync(candidate).isFile()) {
    return readFileSync(candidate, 'utf8').trim();
  }
  return notesArg;
}

function resolvePrivateKey() {
  const raw = process.env.TAURI_SIGNING_PRIVATE_KEY?.trim();
  if (!raw) {
    throw new Error('TAURI_SIGNING_PRIVATE_KEY is required (file path or key content).');
  }
  if (!raw.includes('\n') && existsSync(raw) && statSync(raw).isFile()) {
    return readFileSync(raw, 'utf8').trim();
  }
  return raw;
}

function run(command, args, options = {}) {
  return execFileSync(command, args, {
    stdio: 'inherit',
    ...options,
  });
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.version) throw new Error('Missing required option: --version');
  if (!args.windows) throw new Error('Missing required option: --windows');

  const sourceExe = resolve(args.windows);
  if (!existsSync(sourceExe) || !statSync(sourceExe).isFile()) {
    throw new Error(`Windows installer not found: ${sourceExe}`);
  }

  const outputDir = resolve(args.output || join(repoRoot, 'releases', args.version, 'vps-updates'));
  mkdirSync(outputDir, { recursive: true });

  const artifactName = `SAG-Wiki-${args.version}-Windows-x64-setup.exe`;
  const targetExe = join(outputDir, artifactName);
  const targetSig = `${targetExe}.sig`;
  const manifestPath = join(outputDir, 'latest-v2.json');

  copyFileSync(sourceExe, targetExe);

  const privateKey = resolvePrivateKey();
  const privateKeyPassword = process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ?? '';
  const tauriCli = join(repoRoot, 'node_modules', '@tauri-apps', 'cli', 'tauri.js');
  if (!existsSync(tauriCli)) {
    throw new Error(`Tauri CLI not found: ${tauriCli}`);
  }

  execFileSync(
    process.execPath,
    [tauriCli, 'signer', 'sign', '--app-version', args.version, targetExe],
    {
      cwd: repoRoot,
      stdio: ['ignore', 'ignore', 'inherit'],
      env: {
        ...process.env,
        TAURI_SIGNING_PRIVATE_KEY: privateKey,
        TAURI_SIGNING_PRIVATE_KEY_PASSWORD: privateKeyPassword,
      },
    },
  );

  if (!existsSync(targetSig)) {
    throw new Error(`Signature file was not generated: ${targetSig}`);
  }

  const tauriConfPath = join(repoRoot, 'src-tauri', 'tauri.conf.json');
  const tauriConf = JSON.parse(readFileSync(tauriConfPath, 'utf8'));
  const pubkey = tauriConf?.plugins?.updater?.pubkey;
  if (!pubkey) {
    throw new Error('Missing plugins.updater.pubkey in src-tauri/tauri.conf.json');
  }

  const payload = readFileSync(targetExe);
  const signature = readFileSync(targetSig, 'utf8').trim();
  const verifiedVersion = verifyUpdate(payload, signature, pubkey, args.version);
  const sha256 = createHash('sha256').update(payload).digest('hex');

  const baseUrl = args.baseUrl.replace(/\/+$/, '');
  const remoteDir = args.remoteDir.replace(/\/+$/, '');
  const notes = resolveNotes(args.notes);
  const manifest = {
    version: args.version,
    notes,
    pub_date: new Date().toISOString(),
    platforms: {
      'windows-x86_64': {
        url: `${baseUrl}/releases/${args.version}/${artifactName}`,
        signature,
      },
    },
  };

  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

  console.log(`Signed & verified version: ${verifiedVersion}`);
  console.log(`Artifact: ${targetExe}`);
  console.log(`SHA-256:  ${sha256}`);
  console.log(`Manifest: ${manifestPath}`);

  if (args.dryRun) {
    console.log('Dry run enabled; skipping SSH/SCP upload.');
    return;
  }

  const remoteReleaseDir = `${remoteDir}/releases/${args.version}`;
  const remoteManifestTmp = `${remoteDir}/latest-v2.json.tmp`;
  const remoteManifest = `${remoteDir}/latest-v2.json`;

  run('ssh', [args.host, `mkdir -p ${shellQuote(remoteReleaseDir)}`]);
  run('scp', [targetExe, targetSig, `${args.host}:${remoteReleaseDir}/`]);
  run('scp', [manifestPath, `${args.host}:${remoteManifestTmp}`]);
  run('ssh', [args.host, `mv ${shellQuote(remoteManifestTmp)} ${shellQuote(remoteManifest)}`]);

  console.log(`Published ${args.version} to ${args.host}:${remoteDir}`);
}

main();
