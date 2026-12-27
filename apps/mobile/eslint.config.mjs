import parser from '@typescript-eslint/parser';
import ts from '@typescript-eslint/eslint-plugin';
import a11y from 'eslint-plugin-jsx-a11y';

export default [{
  files: ['**/*.ts', '**/*.tsx'],
  languageOptions: { parser, parserOptions: { ecmaFeatures: { jsx: true } } },
  plugins: { '@typescript-eslint': ts, 'jsx-a11y': a11y },
  rules: {
    ...a11y.flatConfigs.recommended.rules,
    '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
  },
}];
