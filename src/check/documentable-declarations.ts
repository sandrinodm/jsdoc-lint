import * as ts from 'typescript/ast';

import type { createSchemaPropertyClassifier } from './schema-declarations.ts';
import type { DocumentableDeclaration } from './types.ts';

/**
 * Name reported for a class or function declaration without a name, such as a default export.
 */
const ANONYMOUS_NAME = '<anonymous>';

/**
 * Identifies declarations that should own a JSDoc block.
 *
 * @param node AST node under inspection.
 * @param classifySchemaProperty Classifier for enabled schema properties.
 * @returns Declaration metadata or null.
 */
export function getDocumentableDeclaration(
  node: ts.Node,
  classifySchemaProperty: ReturnType<typeof createSchemaPropertyClassifier>,
): DocumentableDeclaration | null {
  return (
    getTopLevelDeclaration(node) ??
    getClassMemberDeclaration(node) ??
    getTypeMemberDeclaration(node) ??
    getVariableDeclaration(node) ??
    getObjectPropertyDeclaration(node) ??
    getSchemaPropertyDeclaration(node, classifySchemaProperty)
  );
}

/**
 * Identifies classes, interfaces, type aliases and function declarations.
 *
 * @param node AST node under inspection.
 * @returns Declaration metadata or null.
 */
function getTopLevelDeclaration(node: ts.Node): DocumentableDeclaration | null {
  if (ts.isClassDeclaration(node)) {
    return createDocumentableDeclaration(
      'ClassDeclaration',
      node.name?.getText() ?? ANONYMOUS_NAME,
      node,
      node,
    );
  }

  if (ts.isInterfaceDeclaration(node)) {
    return createDocumentableDeclaration('InterfaceDeclaration', node.name.getText(), node, node);
  }

  if (ts.isTypeAliasDeclaration(node)) {
    return createDocumentableDeclaration('TypeAliasDeclaration', node.name.getText(), node, node);
  }

  if (ts.isFunctionDeclaration(node)) {
    return createDocumentableDeclaration(
      'FunctionDeclaration',
      node.name?.getText() ?? ANONYMOUS_NAME,
      node,
      node,
    );
  }

  return null;
}

/**
 * Identifies class members and methods of object literals assigned to a top-level const.
 *
 * @param node AST node under inspection.
 * @returns Declaration metadata or null.
 */
function getClassMemberDeclaration(node: ts.Node): DocumentableDeclaration | null {
  if (ts.isMethodDeclaration(node) && isDocumentableMethodLikeDeclaration(node)) {
    return createDocumentableDeclaration('MethodDeclaration', node.name.getText(), node, node);
  }

  if (ts.isGetAccessorDeclaration(node) && isDocumentableMethodLikeDeclaration(node)) {
    return createDocumentableDeclaration('GetAccessor', node.name.getText(), node, node);
  }

  if (ts.isSetAccessorDeclaration(node) && isDocumentableMethodLikeDeclaration(node)) {
    return createDocumentableDeclaration('SetAccessor', node.name.getText(), node, node);
  }

  if (ts.isPropertyDeclaration(node)) {
    const functionPropertyKind = getFunctionPropertyKind(node.initializer);
    if (functionPropertyKind) {
      return createDocumentableDeclaration(functionPropertyKind, node.name.getText(), node, node);
    }
  }

  if (ts.isPropertyDeclaration(node) && isNamedDeclarationMember(node.parent)) {
    return createDocumentableDeclaration('PropertyDeclaration', node.name.getText(), node, node);
  }

  return null;
}

/**
 * Identifies members of interfaces and of type literals that need documenting.
 *
 * @param node AST node under inspection.
 * @returns Declaration metadata or null.
 */
function getTypeMemberDeclaration(node: ts.Node): DocumentableDeclaration | null {
  if (ts.isPropertySignatureDeclaration(node) && isDocumentableTypeMember(node.parent)) {
    return createDocumentableDeclaration('PropertySignature', node.name.getText(), node, node);
  }

  if (ts.isMethodSignatureDeclaration(node) && isDocumentableTypeMember(node.parent)) {
    return createDocumentableDeclaration('MethodSignature', node.name.getText(), node, node);
  }

  return null;
}

/**
 * Returns the failure kind for a property whose value is a function.
 *
 * @param initializer Property value.
 * @returns The arrow or function-expression property kind, or null for any other value.
 */
function getFunctionPropertyKind(initializer: ts.Expression | undefined): string | null {
  if (initializer === undefined) {
    return null;
  }

  if (ts.isArrowFunction(initializer)) {
    return 'ArrowFunctionProperty';
  }

  if (ts.isFunctionExpression(initializer)) {
    return 'FunctionExpressionProperty';
  }

  return null;
}

/**
 * Identifies top-level const statements and function-valued variable declarations.
 *
 * @param node AST node under inspection.
 * @returns Declaration metadata or null.
 */
function getVariableDeclaration(node: ts.Node): DocumentableDeclaration | null {
  if (ts.isVariableStatement(node) && isTopLevelConstStatement(node)) {
    const declaration = node.declarationList.declarations[0];
    if (!declaration || isFunctionLikeInitializer(declaration.initializer)) {
      return null;
    }

    return createDocumentableDeclaration(
      'TopLevelConstDeclaration',
      declaration.name.getText(),
      node,
      declaration,
    );
  }

  if (
    ts.isVariableDeclaration(node) &&
    node.initializer &&
    (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))
  ) {
    const statement = findVariableStatement(node);
    const isOnlyDeclaration =
      ts.isVariableDeclarationList(node.parent) && node.parent.declarations.length === 1;
    return createDocumentableDeclaration(
      ts.isArrowFunction(node.initializer) ? 'ArrowFunction' : 'FunctionExpression',
      node.name.getText(),
      isOnlyDeclaration && statement ? statement : node,
      node,
    );
  }

  return null;
}

/**
 * Identifies direct properties of an object literal assigned to a top-level const.
 *
 * @param node AST node under inspection.
 * @returns Declaration metadata or null.
 */
function getObjectPropertyDeclaration(node: ts.Node): DocumentableDeclaration | null {
  if (ts.isPropertyAssignment(node) && isTopLevelConstObjectProperty(node)) {
    return createDocumentableDeclaration(
      getFunctionPropertyKind(node.initializer) ?? 'TopLevelConstPropertyAssignment',
      node.name.getText(),
      node,
      node,
    );
  }

  if (ts.isShorthandPropertyAssignment(node) && isTopLevelConstObjectProperty(node)) {
    return createDocumentableDeclaration(
      'TopLevelConstShorthandProperty',
      node.name.getText(),
      node,
      node,
    );
  }

  return null;
}

/**
 * Identifies Drizzle and Zod schema properties when their checks are enabled.
 *
 * @param node AST node under inspection.
 * @param classifySchemaProperty Classifier for enabled schema properties.
 * @returns Declaration metadata or null.
 */
function getSchemaPropertyDeclaration(
  node: ts.Node,
  classifySchemaProperty: ReturnType<typeof createSchemaPropertyClassifier>,
): DocumentableDeclaration | null {
  if (!ts.isPropertyAssignment(node) && !ts.isShorthandPropertyAssignment(node)) {
    return null;
  }

  const schemaPropertyKind = classifySchemaProperty(node);
  if (!schemaPropertyKind) {
    return null;
  }

  return createDocumentableDeclaration(schemaPropertyKind, node.name.getText(), node, node);
}

/**
 * Checks whether a method-like declaration is a class member or a direct member of a top-level
 * object constant.
 *
 * @param node Method-like declaration to inspect.
 * @returns True when the declaration belongs to a documentable boundary.
 */
function isDocumentableMethodLikeDeclaration(
  node: ts.MethodDeclaration | ts.GetAccessorDeclaration | ts.SetAccessorDeclaration,
): boolean {
  return (
    ts.isClassDeclaration(node.parent) ||
    (ts.isObjectLiteralExpression(node.parent) && isTopLevelConstObjectLiteral(node.parent))
  );
}

/**
 * Checks whether a node is a class declaration whose members should be documented individually.
 *
 * @param node AST node to inspect.
 * @returns True when the node is a named class declaration.
 */
function isNamedDeclarationMember(node: ts.Node): boolean {
  return ts.isClassDeclaration(node);
}

/**
 * Checks whether a type member belongs to a supported documentable type.
 *
 * @param node AST node to inspect.
 * @returns True when the member belongs to a documentable type.
 */
function isDocumentableTypeMember(node: ts.Node): boolean {
  if (ts.isInterfaceDeclaration(node)) {
    return true;
  }

  /* v8 ignore next 3 -- TypeScript property and method signatures only have interface or type-literal parents. */
  if (!ts.isTypeLiteralNode(node)) {
    return false;
  }

  return ts.isTypeAliasDeclaration(node.parent) || isClassExtendsTypeArgument(node);
}

/**
 * Checks whether a type literal is a type argument in a class extends expression.
 *
 * @param node Type literal node to inspect.
 * @returns True when the type literal describes an extended class's inline type argument.
 */
function isClassExtendsTypeArgument(node: ts.TypeLiteralNode): boolean {
  let expression: ts.Node = node.parent;
  while (ts.isCallExpression(expression)) {
    const parent = expression.parent;
    if (ts.isExpressionWithTypeArguments(parent)) {
      expression = parent;
      break;
    }

    if (!ts.isCallExpression(parent) || parent.expression !== expression) {
      return false;
    }

    expression = parent;
  }

  if (!ts.isExpressionWithTypeArguments(expression)) {
    return false;
  }

  const heritageClause = expression.parent;
  return (
    ts.isHeritageClause(heritageClause) &&
    heritageClause.token === ts.SyntaxKind.ExtendsKeyword &&
    ts.isClassDeclaration(heritageClause.parent)
  );
}

/**
 * Creates a normalized documentable-declaration descriptor.
 *
 * @param kind Failure kind label.
 * @param name Display name.
 * @param jsDocTarget Node that should own the JSDoc block.
 * @param reportTarget Node used for line reporting.
 * @returns Normalized descriptor.
 */
function createDocumentableDeclaration(
  kind: string,
  name: string,
  jsDocTarget: ts.Node,
  reportTarget: ts.Node,
): DocumentableDeclaration {
  return {
    kind,
    name,
    jsDocTarget,
    reportTarget,
  };
}

/**
 * Finds the nearest enclosing variable statement for a variable declaration.
 *
 * @param node Variable declaration node.
 * @returns Enclosing variable statement when present.
 */
function findVariableStatement(node: ts.VariableDeclaration): ts.VariableStatement | null {
  let current: ts.Node = node.parent;
  while (!ts.isSourceFile(current)) {
    if (ts.isVariableStatement(current)) {
      return current;
    }

    current = current.parent;
  }

  return null;
}

/**
 * Checks whether a variable statement is a top-level const with a single declaration.
 *
 * @param node Variable statement to inspect.
 * @returns True when the statement should be documented as a top-level const.
 */
function isTopLevelConstStatement(node: ts.VariableStatement): boolean {
  return (
    ts.isSourceFile(node.parent) &&
    (node.declarationList.flags & ts.NodeFlags.Const) !== 0 &&
    node.declarationList.declarations.length === 1
  );
}

/**
 * Checks whether a property belongs to the direct object literal initializer of a top-level const.
 *
 * @param node Object literal property to inspect.
 * @returns True when the property should be documented.
 */
function isTopLevelConstObjectProperty(
  node: ts.PropertyAssignment | ts.ShorthandPropertyAssignment,
): boolean {
  return ts.isObjectLiteralExpression(node.parent) && isTopLevelConstObjectLiteral(node.parent);
}

/**
 * Checks whether an object literal is the direct initializer of a top-level const declaration.
 *
 * @param node Object literal expression to inspect.
 * @returns True when the object literal belongs to a top-level const.
 */
function isTopLevelConstObjectLiteral(node: ts.ObjectLiteralExpression): boolean {
  const parent = node.parent;
  if (!ts.isVariableDeclaration(parent)) {
    const expressionParent = unwrapExpressionParent(parent);
    if (!expressionParent || !ts.isVariableDeclaration(expressionParent)) {
      return false;
    }

    return isTopLevelConstVariableDeclaration(expressionParent);
  }

  return isTopLevelConstVariableDeclaration(parent);
}

/**
 * Checks whether a variable declaration belongs to a top-level const statement.
 *
 * @param parent Variable declaration to inspect.
 * @returns True when the variable declaration belongs to a top-level const.
 */
function isTopLevelConstVariableDeclaration(parent: ts.VariableDeclaration): boolean {
  const statement = findVariableStatement(parent);
  return Boolean(statement && isTopLevelConstStatement(statement));
}

/**
 * Walks through expression wrappers back to the declaration that owns the expression.
 *
 * @param node Expression wrapper or parent node to inspect.
 * @returns The first non-wrapper parent node.
 */
function unwrapExpressionParent(node: ts.Node): ts.Node | undefined {
  let current = node;
  while (
    ts.isAsExpression(current) ||
    ts.isParenthesizedExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isTypeAssertion(current) ||
    ts.isNonNullExpression(current)
  ) {
    current = current.parent;
  }

  return current;
}

/**
 * Checks whether an initializer is already handled by the function-like declaration rules.
 *
 * @param initializer Variable initializer.
 * @returns True when the initializer is a function expression or arrow function.
 */
function isFunctionLikeInitializer(initializer: ts.Expression | undefined): boolean {
  return Boolean(
    initializer && (ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer)),
  );
}
