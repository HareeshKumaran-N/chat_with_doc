import tseslint from 'typescript-eslint';
import declarationSpacing from '../eslint.spacing.mjs';

export default tseslint.config(...tseslint.configs.recommended, declarationSpacing);
