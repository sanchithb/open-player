// The specification's examples use jsonc code blocks (JSON with comments). Prism has no "jsonc"
// grammar, but its JSON grammar already tokenises line and block comments, so jsonc reuses it.
// prism-react-renderer owns the Prism instance that Docusaurus code blocks use.
import {Prism} from 'prism-react-renderer';

Prism.languages.jsonc = Prism.languages.json;
