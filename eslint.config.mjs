import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import obsidian from 'eslint-plugin-obsidianmd';

export default tseslint.config(
  {
    ignores: ['main.js', 'dist/**', 'release/**']
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    plugins: {
      obsidian
    },
    languageOptions: {
      globals: {
        ...globals.browser,
        ...globals.node
      }
    },
    rules: {
      ...obsidian.configs.recommended.rules
    }
  }
);
