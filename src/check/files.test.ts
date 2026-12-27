import type { TestContext } from 'vite-plus/test';

import { ok } from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import * as ts from 'typescript/ast';
import { describe, expect, it } from 'vite-plus/test';

import { normalizeOptions } from './config.js';
import {
  collectPackageInfos,
  collectSourceFiles,
  parseSourceFile,
  parseSourceFiles,
  parseSourceText,
  shouldScanPath,
  toRelativePath,
} from './files.js';

describe('files', () => {
  it('collects packages and source files with path, extension, and filename filters', async (context) => {
    const workspaceRoot = await createWorkspace(context, {
      'target/package.json': JSON.stringify({ name: '@scope/excluded-root' }),
      'target/src/index.ts': 'export function excludedRoot() {}',
      'single/package.json': JSON.stringify({ name: '@scope/single' }),
      'single/src/index.js': 'export function singleJs() {}',
      'packages/README.md': 'not a package',
      'packages/not-package/src/index.ts': 'export function notPackage() {}',
      'packages/skip/package.json': JSON.stringify({ name: '@scope/skip' }),
      'packages/skip/src/index.ts': 'export function skippedPackage() {}',
      'packages/keep/package.json': JSON.stringify({ name: '@scope/keep' }),
      'packages/keep/src/index.cjs': 'function cjsFile() {}',
      'packages/keep/src/loop.ts': 'for (const loopArrow = () => {}; false;) {}',
      'packages/keep/src/skip.test.ts': 'export function skippedTest() {}',
      'packages/keep/src/generated/skip.ts': 'export function skippedGenerated() {}',
      'packages/keep/src/nope.css': '.ignored {}',
    });
    await symlink(
      join(workspaceRoot, 'single/src/index.js'),
      join(workspaceRoot, 'packages/keep/src/link.js'),
    );

    const options = normalizeOptions({
      workspaceRoot,
      roots: ['missing', 'target', 'single', 'packages'],
      excludePaths: ['target', 'packages/skip', './packages/keep/src/generated/', ''],
      excludeFiles: [String.raw`skip\.test\.ts$`],
      includeExtensions: ['.js', '.cjs', '.ts'],
    });
    const packageInfos = collectPackageInfos(options);
    expect(packageInfos.map((packageInfo) => packageInfo.name)).toEqual([
      '@scope/keep',
      '@scope/single',
    ]);

    const keepPackage = packageInfos.find((packageInfo) => packageInfo.name === '@scope/keep');
    expect(keepPackage).toBeDefined();
    expect(
      collectSourceFiles(keepPackage?.root ?? '', options).map((filePath) =>
        toRelativePath(filePath, workspaceRoot),
      ),
    ).toEqual(['packages/keep/src/index.cjs', 'packages/keep/src/loop.ts']);
  });

  it('checks target filters and parser script kinds', async (context) => {
    const workspaceRoot = await createWorkspace(context, {
      'src/file.js': 'export function jsFile() {}',
      'src/file.cjs': 'function cjsFile() {}',
      'src/file.mjs': 'export function mjsFile() {}',
      'src/file.jsx': 'export function jsxFile() { return <div />; }',
      'src/file.tsx': 'export function tsxFile() { return <div />; }',
      'src/file.ts': 'export function tsFile() {}',
    });
    expect(shouldScanPath(join(workspaceRoot, 'src'), [])).toBe(true);
    expect(
      shouldScanPath(join(workspaceRoot, 'src/file.ts'), [join(workspaceRoot, 'src/file.ts')]),
    ).toBe(true);
    expect(shouldScanPath(join(workspaceRoot, 'src/file.ts'), [join(workspaceRoot, 'src')])).toBe(
      true,
    );
    expect(shouldScanPath(join(workspaceRoot, 'src'), [join(workspaceRoot, 'src/file.ts')])).toBe(
      true,
    );
    expect(shouldScanPath(join(workspaceRoot, 'other'), [join(workspaceRoot, 'src/file.ts')])).toBe(
      false,
    );
    expect(parseSourceFiles([])).toEqual([]);

    const scriptKinds = {
      js: ts.ScriptKind.JS,
      cjs: ts.ScriptKind.JS,
      mjs: ts.ScriptKind.JS,
      jsx: ts.ScriptKind.JSX,
      tsx: ts.ScriptKind.TSX,
      ts: ts.ScriptKind.TS,
    };
    for (const [extension, scriptKind] of Object.entries(scriptKinds)) {
      expect(parseSourceFile(join(workspaceRoot, `src/file.${extension}`)).scriptKind).toBe(
        scriptKind,
      );
    }
  });

  it('keeps ordered ASTs usable after parsing disk files and in-memory overrides', async (context) => {
    const jsDoc = ['/**', ' * Renders an element.', ' * @returns A JSX element.', ' */'].join(
      '\r\n',
    );
    const tsxText = [
      jsDoc,
      'export function render() { return <div />; }',
      'const unfinished =',
    ].join('\r\n');
    const workspaceRoot = await createWorkspace(context, {
      'src/a.mjs': 'export const original = 1;',
      'src/z.tsx': tsxText,
    });
    const tsxPath = join(workspaceRoot, 'src/z.tsx');
    const filePaths = [tsxPath, join(workspaceRoot, 'src/a.mjs')];
    const parsed = parseSourceFiles(filePaths);
    expect(parsed.map(({ filePath }) => filePath)).toEqual(filePaths);
    expect(parsed.map(({ sourceFile }) => sourceFile.scriptKind)).toEqual([
      ts.ScriptKind.TSX,
      ts.ScriptKind.JS,
    ]);

    const overrideText = tsxText.replace('<div />', '<span />');
    const override = parseSourceText(tsxPath, overrideText);
    expect(await readFile(tsxPath, 'utf8')).toBe(tsxText);
    const [disk] = parsed;
    ok(disk);
    for (const { sourceFile, text, jsx } of [
      { sourceFile: disk.sourceFile, text: tsxText, jsx: '<div />' },
      { sourceFile: override, text: overrideText, jsx: '<span />' },
    ]) {
      expect(sourceFile.fileName).toBe(tsxPath.replaceAll(sep, '/'));
      expect(sourceFile.text).toBe(text);
      const [render, unfinished] = sourceFile.statements;
      expect(render?.parent).toBe(sourceFile);
      expect(render?.jsDoc?.[0]?.parent).toBe(render);
      expect(render?.jsDoc?.[0]?.getText()).toBe(jsDoc);
      expect(render?.getStart()).toBe(sourceFile.getPositionOfLineAndCharacter(4, 0));
      expect(unfinished?.getText()).toBe('const unfinished =');

      const jsxElements: Array<string> = [];
      const visit = (node: ts.Node): void => {
        if (ts.isJsxSelfClosingElement(node)) {
          jsxElements.push(node.getText());
        }

        node.forEachChild(visit);
      };
      visit(sourceFile);
      expect(jsxElements).toEqual([jsx]);
    }
  });
});

async function createWorkspace(
  context: TestContext,
  files: Record<string, string>,
): Promise<string> {
  const workspaceRoot = await mkdtemp(join(tmpdir(), 'jsdoc-lint-check-'));
  context.onTestFinished(() => rm(workspaceRoot, { recursive: true, force: true }));

  const writes = await Promise.allSettled(
    Object.entries(files).map(async ([filePath, contents]) => {
      const absolutePath = join(workspaceRoot, filePath);
      await mkdir(join(absolutePath, '..'), { recursive: true });
      await writeFile(absolutePath, contents);
    }),
  );
  const failedWrite = writes.find((write) => write.status === 'rejected');
  if (failedWrite) {
    throw failedWrite.reason;
  }

  return workspaceRoot;
}
