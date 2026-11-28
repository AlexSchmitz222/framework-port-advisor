// SPDX-License-Identifier: GPL-2.0-or-later
//
// ESLint (flat config) following the GJS style guide:
// https://gjs.guide/guides/gjs/style-guide.html
import js from '@eslint/js';
import globals from 'globals';

const gjsGlobals = {
    console: 'readonly',
    global: 'readonly',
    ARGV: 'readonly',
    print: 'readonly',
    printerr: 'readonly',
    TextDecoder: 'readonly',
    TextEncoder: 'readonly',
    setTimeout: 'readonly',
    clearTimeout: 'readonly',
};

export default [
    {ignores: ['node_modules/', 'build/', 'diagnostics/', 'docs/']},
    js.configs.recommended,
    {
        files: ['**/*.js', '**/*.mjs'],
        languageOptions: {
            ecmaVersion: 2022,
            sourceType: 'module',
            globals: gjsGlobals,
        },
        rules: {
            'eqeqeq': 'error',
            'no-var': 'error',
            'prefer-const': 'error',
            'no-shadow': 'warn',
            'no-multi-assign': 'off',           // used deliberately for resetting ids in disable()
            'no-unused-vars': ['error', {varsIgnorePattern: '^_', argsIgnorePattern: '^_'}],
            'no-use-before-define': ['error', {functions: false, classes: true, variables: true}],
            'consistent-return': 'error',
            'no-await-in-loop': 'warn',
            'no-loop-func': 'warn',
            'no-restricted-globals': ['error',
                {name: 'log', message: 'Use console.log()'},
                {name: 'logError', message: 'Use console.warn() or console.error()'}],
            'no-restricted-syntax': ['error', {
                selector: 'MethodDefinition[key.name="_init"] CallExpression[arguments.length<=1][callee.object.type="Super"][callee.property.name="_init"]',
                message: 'Use constructor() and super()',
            }],
            'indent': ['error', 4, {
                SwitchCase: 0,
                // GNOME style: the class passed to GObject.registerClass() is not indented.
                ignoredNodes: ['CallExpression[callee.object.name=GObject][callee.property.name=registerClass] > ClassExpression:first-child'],
            }],
            'quotes': ['error', 'single', {avoidEscape: true}],
            'semi': ['error', 'always'],
            'comma-dangle': ['error', 'always-multiline'],
            'object-curly-spacing': ['error', 'never'],
            'arrow-parens': ['error', 'as-needed'],
            'max-len': ['warn', {code: 200, ignoreStrings: true, ignoreTemplateLiterals: true}],
            'no-trailing-spaces': 'error',
            'eol-last': 'error',
        },
    },
    {
        files: ['tests/**/*.mjs', 'eslint.config.js'],
        languageOptions: {globals: globals.node},
    },
];
