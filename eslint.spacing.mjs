import stylistic from '@stylistic/eslint-plugin';

export default {
  name: 'virallens/declaration-spacing',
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
    ],
  },
};
