import { defineConfig, globalIgnores } from 'eslint/config';
import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTypeScript from 'eslint-config-next/typescript';
import statementFormatting from '../eslint.spacing.mjs';

export default defineConfig([
  ...nextVitals,
  ...nextTypeScript,
  statementFormatting,
  globalIgnores(['.next/**', 'next-env.d.ts']),
]);
