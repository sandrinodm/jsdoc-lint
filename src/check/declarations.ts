import * as ts from 'typescript/ast';

import type { SchemaJsDocOptions } from './schema-declarations.ts';
import type { DocumentableDeclaration, FailureEntry } from './types.ts';

import { getDocumentableDeclaration } from './documentable-declarations.ts';
import { createSchemaPropertyClassifier } from './schema-declarations.ts';

/**
 * Walks a source file and reports documentable declarations missing JSDoc.
 *
 * @param sourceFile Parsed source file to inspect.
 * @param onFailure Callback invoked for each missing-doc hit.
 * @param options Optional schema-member rules.
 * @returns Nothing.
 */
export function visitSourceFile(
  sourceFile: ts.SourceFile,
  onFailure: (entry: Pick<FailureEntry, 'kind' | 'line' | 'name'>) => void,
  options: SchemaJsDocOptions = {},
): void {
  const classifySchemaProperty = createSchemaPropertyClassifier(sourceFile, options);

  /**
   * Visits each node in the source file and reports missing JSDoc on documentable declarations.
   *
   * @param node AST node to inspect.
   * @returns Nothing.
   */
  const visit = (node: ts.Node): void => {
    const candidate = getDocumentableDeclaration(node, classifySchemaProperty);
    if (candidate) {
      const { line } = sourceFile.getLineAndCharacterOfPosition(
        candidate.reportTarget.getStart(sourceFile),
      );

      if (!hasRequiredJsDoc(candidate, sourceFile)) {
        onFailure({
          kind: candidate.kind,
          line: line + 1,
          name: candidate.name,
        });
      } else if (!hasRequiredMemberSpacing(candidate, sourceFile)) {
        onFailure({
          kind: `${candidate.kind}Spacing`,
          line: line + 1,
          name: candidate.name,
        });
      }
    }

    node.forEachChild(visit);
  };
  visit(sourceFile);
}

/**
 * Checks whether a declaration has the required JSDoc shape.
 *
 * @param declaration Documentable declaration metadata.
 * @param sourceFile Source file that owns the declaration.
 * @returns True when the declaration satisfies the JSDoc requirement.
 */
function hasRequiredJsDoc(
  declaration: DocumentableDeclaration,
  sourceFile: ts.SourceFile,
): boolean {
  const jsDocBlocks = getJsDocBlocks(declaration.jsDocTarget);
  if (jsDocBlocks.length === 0) {
    return false;
  }

  return jsDocBlocks.some((block) => isMultiLineJsDoc(block, sourceFile));
}

/**
 * Checks whether a documented property member is separated from the next documented member by a
 * blank line.
 *
 * @param declaration Documentable declaration metadata.
 * @param sourceFile Source file that owns the declaration.
 * @returns True when member spacing satisfies the rule.
 */
function hasRequiredMemberSpacing(
  declaration: DocumentableDeclaration,
  sourceFile: ts.SourceFile,
): boolean {
  if (
    declaration.kind !== 'PropertySignature' &&
    declaration.kind !== 'MethodSignature' &&
    declaration.kind !== 'PropertyDeclaration' &&
    declaration.kind !== 'DrizzleSchemaProperty' &&
    declaration.kind !== 'ZodSchemaProperty' &&
    declaration.kind !== 'TopLevelConstDeclaration' &&
    declaration.kind !== 'TopLevelConstPropertyAssignment' &&
    declaration.kind !== 'TopLevelConstShorthandProperty'
  ) {
    return true;
  }

  const nextMember = getNextSiblingDeclarationNode(declaration.jsDocTarget);
  const [firstNextMemberJsDoc] = getJsDocBlocks(nextMember);
  if (!nextMember || !firstNextMemberJsDoc) {
    return true;
  }

  const currentEndLine = sourceFile.getLineAndCharacterOfPosition(
    declaration.reportTarget.getEnd(),
  ).line;
  const nextCommentStartLine = sourceFile.getLineAndCharacterOfPosition(
    firstNextMemberJsDoc.getStart(sourceFile),
  ).line;
  return nextCommentStartLine - currentEndLine >= 2;
}

/**
 * Collects JSDoc blocks attached to a declaration node.
 *
 * @param node AST node to inspect.
 * @returns Attached JSDoc blocks.
 */
function getJsDocBlocks(node: ts.Node | undefined): Array<ts.JSDoc> {
  if (!node) {
    return [];
  }

  return (node.jsDoc ?? []).filter(ts.isJSDoc);
}

/**
 * Checks whether a JSDoc block spans more than one source line.
 *
 * @param block JSDoc block to inspect.
 * @param sourceFile Source file that owns the block.
 * @returns True when the block is written over multiple lines.
 */
function isMultiLineJsDoc(block: ts.JSDoc, sourceFile: ts.SourceFile): boolean {
  return block.getText(sourceFile).includes('\n');
}

/**
 * Returns the next sibling declaration node for members or top-level statements.
 *
 * @param node Current declaration node.
 * @returns The next sibling declaration node when present.
 */
function getNextSiblingDeclarationNode(node: ts.Node): ts.Node | undefined {
  const siblings = getSiblingNodes(node.parent);
  return siblings[siblings.indexOf(node) + 1];
}

/**
 * Returns the members, properties or statements a declaration sits among.
 *
 * @param parent Parent of the declaration.
 * @returns The parent's member, property or statement list.
 */
function getSiblingNodes(parent: ts.Node): ReadonlyArray<ts.Node> {
  if (
    ts.isInterfaceDeclaration(parent) ||
    ts.isTypeLiteralNode(parent) ||
    ts.isClassDeclaration(parent)
  ) {
    return parent.members;
  }

  if (ts.isObjectLiteralExpression(parent)) {
    return parent.properties;
  }

  /* v8 ignore next 3 -- every other declaration that needs spacing is a top-level statement. */
  if (!ts.isSourceFile(parent)) {
    return [];
  }

  return parent.statements;
}
