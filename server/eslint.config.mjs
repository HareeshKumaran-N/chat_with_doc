import tseslint from 'typescript-eslint';
import statementFormatting from '../eslint.spacing.mjs';

export default tseslint.config(...tseslint.configs.recommended, statementFormatting, {
  rules: { '@stylistic/function-call-argument-newline': ['error', 'consistent'] },
});
