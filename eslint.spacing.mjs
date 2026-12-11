import stylistic from '@stylistic/eslint-plugin';

const blockStatement = { selector: ':matches(BlockStatement, SwitchCase, StaticBlock) > *' };

export default {
  name: 'virallens/statement-formatting',
  files: ['**/*.{js,jsx,mjs,cjs,ts,tsx}'],
  plugins: { '@stylistic': stylistic },
  rules: {
    '@stylistic/padding-line-between-statements': [
      'error',
      {
        blankLine: 'always',
        prev: ['const', 'let', 'var', 'function'],
        next: '*',
      },
      {
        blankLine: 'always',
        prev: {
          selector: [
            'ExportNamedDeclaration[declaration.type="VariableDeclaration"]',
            'ExportNamedDeclaration[declaration.type="FunctionDeclaration"]',
            'ExportDefaultDeclaration[declaration.type="FunctionDeclaration"]',
          ].join(', '),
        },
        next: '*',
      },
      {
        blankLine: 'always',
        prev: blockStatement,
        next: blockStatement,
      },
    ],
    '@stylistic/brace-style': ['error', 'allman', { allowSingleLine: false }],
    '@stylistic/indent': ['error', 2, { SwitchCase: 1 }],
    '@stylistic/no-trailing-spaces': 'error',
    '@stylistic/no-multiple-empty-lines': ['error', { max: 1 }],
  },
};
