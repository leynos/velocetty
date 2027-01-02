/** @file Parser and compiler for deterministic `when` expressions. */
import type {CompiledWhenExpression, WhenComparisonOperator, WhenExpressionNode} from '@shared/types/context-keys';

import {isComparisonOperator, tokenize, type Token, type TokenKind} from './context-key-tokenizer';
import {WhenExpressionSyntaxError} from './context-key-syntax-error';

class Parser {
  private cursor = 0;

  constructor(
    private readonly source: string,
    private readonly tokens: Token[]
  ) {}

  parse(): WhenExpressionNode {
    const expression = this.parseOr();
    this.expect('eof');
    return expression;
  }

  private parseOr(): WhenExpressionNode {
    let left = this.parseAnd();
    while (this.matchOperator('||')) {
      left = {kind: 'logical', operator: '||', left, right: this.parseAnd()};
    }
    return left;
  }

  private parseAnd(): WhenExpressionNode {
    let left = this.parseComparison();
    while (this.matchOperator('&&')) {
      left = {kind: 'logical', operator: '&&', left, right: this.parseComparison()};
    }
    return left;
  }

  private parseComparison(): WhenExpressionNode {
    const left = this.parseUnary();
    const operator = this.matchComparisonOperator();
    if (!operator) {
      return left;
    }

    return {
      kind: 'comparison',
      operator,
      left,
      right: this.parseUnary()
    };
  }

  private parseUnary(): WhenExpressionNode {
    return this.matchOperator('!') ? {kind: 'unary', operator: '!', operand: this.parseUnary()} : this.parsePrimary();
  }

  private parsePrimary(): WhenExpressionNode {
    if (this.consume('lparen')) {
      const expression = this.parseOr();
      this.expect('rparen');
      return expression;
    }

    if (this.consume('identifier')) {
      return {kind: 'identifier', key: this.previous().lexeme};
    }

    const token = this.peek();
    if (token.kind === 'literal') {
      this.cursor += 1;
      return {kind: 'literal', value: token.literal};
    }

    throw new WhenExpressionSyntaxError(`Unexpected token '${token.lexeme}'`, this.source, token.index);
  }

  private consume(kind: TokenKind): boolean {
    if (!this.check(kind)) {
      return false;
    }

    this.cursor += 1;
    return true;
  }

  private matchOperator(operator: string): boolean {
    const token = this.peek();
    if (token.kind !== 'operator' || token.lexeme !== operator) {
      return false;
    }

    this.cursor += 1;
    return true;
  }

  private matchComparisonOperator(): WhenComparisonOperator | null {
    const token = this.peek();
    if (token.kind !== 'operator' || !isComparisonOperator(token.lexeme)) {
      return null;
    }

    this.cursor += 1;
    return token.lexeme;
  }

  private expect(kind: TokenKind): void {
    if (this.consume(kind)) {
      return;
    }

    const token = this.peek();
    throw new WhenExpressionSyntaxError(`Expected ${kind} but found '${token.lexeme}'`, this.source, token.index);
  }

  private check(kind: TokenKind): boolean {
    return this.peek().kind === kind;
  }

  private peek(): Token {
    const token = this.tokens.at(this.cursor);
    if (!token) throw new WhenExpressionSyntaxError('Unexpected end of expression', this.source, this.source.length);
    return token;
  }

  private previous(): Token {
    const token = this.tokens.at(this.cursor - 1);
    if (!token) throw new WhenExpressionSyntaxError('No previous token', this.source, 0);
    return token;
  }
}

const freezeNode = (node: WhenExpressionNode): WhenExpressionNode => {
  if (node.kind === 'unary') {
    return Object.freeze({...node, operand: freezeNode(node.operand)});
  }

  if (node.kind === 'logical' || node.kind === 'comparison') {
    return Object.freeze({...node, left: freezeNode(node.left), right: freezeNode(node.right)});
  }

  return Object.freeze({...node});
};

/** Parses a `when` expression into an immutable AST. */
export const parseWhenExpression = (expression: string): WhenExpressionNode =>
  freezeNode(new Parser(expression, tokenize(expression)).parse());

/** Compiles a `when` expression to a stable source/AST payload. */
export const compileWhenExpression = (expression: string): CompiledWhenExpression =>
  Object.freeze({source: expression, ast: parseWhenExpression(expression)});

export {WhenExpressionSyntaxError} from './context-key-syntax-error';
