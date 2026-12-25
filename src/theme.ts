// Home Assistant's design tokens: light by default, plus the overrides it applies in dark mode.
import { coreStyles } from '@ha/resources/theme/core.globals';
import { mainStyles } from '@ha/resources/theme/main.globals';
import { typographyStyles } from '@ha/resources/theme/typography.globals';
import { darkSemanticVariables, semanticStyles } from '@ha/resources/theme/semantic.globals';
import { colorStylesCollection, darkColorVariables } from '@ha/resources/theme/color';
import { waMainStyles } from '@ha/resources/theme/wa.globals';
const dark = Object.entries({ ...darkColorVariables, ...darkSemanticVariables })
	.map(([k, v]) => `--${k}:${v}`)
	.join(';');
export default [coreStyles, mainStyles, typographyStyles, semanticStyles, ...colorStylesCollection, waMainStyles].join('') +
	`@media (prefers-color-scheme:dark){html{color-scheme:dark;${dark}}}`;
