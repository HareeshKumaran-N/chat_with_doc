import tseslint from 'typescript-eslint';
import statementFormatting from '../eslint.spacing.mjs';

export default tseslint.config(...tseslint.configs.recommended, statementFormatting);
