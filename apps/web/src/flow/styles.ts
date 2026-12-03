import type { CSSProperties } from 'react';
import {
  AlertTriangle,
  Award,
  Battery,
  Bell,
  Book,
  Briefcase,
  Building2,
  Calendar,
  Camera,
  CheckCircle2,
  ClipboardCheck,
  ClipboardList,
  Clock,
  Cloud,
  Cog,
  CreditCard,
  Database,
  DollarSign,
  Download,
  Eye,
  File,
  FileText,
  Flag,
  Folder,
  GitBranch,
  Globe,
  GraduationCap,
  Hammer,
  Heart,
  HelpCircle,
  Home,
  Image,
  Info,
  Key,
  Laptop,
  Lightbulb,
  Link,
  ListChecks,
  Lock,
  Mail,
  MapPin,
  Megaphone,
  MessageSquare,
  Monitor,
  Package,
  Paperclip,
  Phone,
  Play,
  Plug,
  Power,
  Printer,
  Receipt,
  RefreshCw,
  Rocket,
  Scale,
  Search,
  Send,
  Server,
  Shield,
  ShoppingCart,
  Smartphone,
  Star,
  Stethoscope,
  StickyNote,
  Target,
  ThumbsUp,
  Timer,
  Trash2,
  Truck,
  Upload,
  User,
  UserPlus,
  Users,
  Video,
  Wifi,
  Workflow,
  Wrench,
  XCircle,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import type { EdgeStyle, FlowNode, NodeStyle, NodeType } from '@ways/schema';

/** Curated icons selectable for nodes. Keys are stored in `node.style.icon`. */
export const ICONS: Record<string, LucideIcon> = {
  workflow: Workflow,
  play: Play,
  flag: Flag,
  'git-branch': GitBranch,
  zap: Zap,
  'clipboard-list': ClipboardList,
  'clipboard-check': ClipboardCheck,
  'list-checks': ListChecks,
  'sticky-note': StickyNote,
  info: Info,
  'help-circle': HelpCircle,
  'alert-triangle': AlertTriangle,
  'check-circle': CheckCircle2,
  'x-circle': XCircle,
  lightbulb: Lightbulb,
  target: Target,
  star: Star,
  'thumbs-up': ThumbsUp,
  heart: Heart,
  award: Award,
  rocket: Rocket,
  bell: Bell,
  megaphone: Megaphone,
  user: User,
  'user-plus': UserPlus,
  users: Users,
  mail: Mail,
  phone: Phone,
  'message-square': MessageSquare,
  send: Send,
  calendar: Calendar,
  clock: Clock,
  timer: Timer,
  'file-text': FileText,
  file: File,
  folder: Folder,
  paperclip: Paperclip,
  download: Download,
  upload: Upload,
  link: Link,
  search: Search,
  eye: Eye,
  camera: Camera,
  image: Image,
  video: Video,
  book: Book,
  'graduation-cap': GraduationCap,
  laptop: Laptop,
  monitor: Monitor,
  smartphone: Smartphone,
  printer: Printer,
  wifi: Wifi,
  server: Server,
  database: Database,
  cloud: Cloud,
  globe: Globe,
  plug: Plug,
  power: Power,
  battery: Battery,
  'refresh-cw': RefreshCw,
  cog: Cog,
  wrench: Wrench,
  hammer: Hammer,
  lock: Lock,
  key: Key,
  shield: Shield,
  briefcase: Briefcase,
  building: Building2,
  home: Home,
  'map-pin': MapPin,
  truck: Truck,
  package: Package,
  'shopping-cart': ShoppingCart,
  'credit-card': CreditCard,
  dollar: DollarSign,
  receipt: Receipt,
  scale: Scale,
  stethoscope: Stethoscope,
  trash: Trash2,
};

export const DEFAULT_ICON: Partial<Record<NodeType, string>> = {
  start: 'play',
  end: 'flag',
  step: 'workflow',
  input: 'clipboard-list',
  subflow: 'workflow',
  note: 'sticky-note',
};

/** Icon to render for a node, or null for none. Decisions default to branch/zap by mode. */
export function nodeIcon(n: FlowNode): LucideIcon | null {
  const name = n.style?.icon;
  if (name === 'none') return null;
  if (name && ICONS[name]) return ICONS[name];
  if (n.type === 'decision') return n.decision?.mode === 'automatic' ? Zap : GitBranch;
  return ICONS[DEFAULT_ICON[n.type] ?? ''] ?? null;
}

export const DEFAULT_ICON_COLOR: Partial<Record<NodeType, string>> = {
  start: 'text-emerald-500',
  end: 'text-rose-500',
  input: 'text-sky-500',
};

/** Palette hues: [500, 600, 700] shades. */
const HUES: [string, string, string, string][] = [
  ['Slate', '#64748b', '#475569', '#334155'],
  ['Red', '#ef4444', '#dc2626', '#b91c1c'],
  ['Orange', '#f97316', '#ea580c', '#c2410c'],
  ['Amber', '#f59e0b', '#d97706', '#b45309'],
  ['Green', '#22c55e', '#16a34a', '#15803d'],
  ['Teal', '#14b8a6', '#0d9488', '#0f766e'],
  ['Sky', '#0ea5e9', '#0284c7', '#0369a1'],
  ['Blue', '#3b82f6', '#2563eb', '#1d4ed8'],
  ['Indigo', '#6366f1', '#4f46e5', '#4338ca'],
  ['Violet', '#8b5cf6', '#7c3aed', '#6d28d9'],
  ['Pink', '#ec4899', '#db2777', '#be185d'],
];

export interface Swatch {
  name: string;
  /** Colours applied to the node when the swatch is chosen. */
  style: Pick<NodeStyle, 'background' | 'border' | 'text'>;
}

/** Soft swatches use a translucent tint so they read well in light and dark mode; text stays the theme colour. */
export const SOFT_SWATCHES: Swatch[] = HUES.map(([name, c500]) => ({ name: `${name} (soft)`, style: { background: `${c500}26`, border: c500, text: undefined } }));
export const SOLID_SWATCHES: Swatch[] = HUES.map(([name, , c600, c700]) => ({ name: `${name} (solid)`, style: { background: c600, border: c700, text: '#ffffff' } }));
/** Single colours for borders, text and connectors. */
export const LINE_COLORS: { name: string; color: string }[] = HUES.map(([name, , c600]) => ({ name, color: c600 }));

export const DASH: Record<string, string | undefined> = { solid: undefined, dashed: '6 4', dotted: '1.5 4' };

/** Corner radius for connector bends. */
export const EDGE_RADIUS = 16;
/** Connector line widths (px); keep in sync with index.css. */
export const EDGE_WIDTH = 2.25;
export const TAKEN_EDGE_WIDTH = 4;

/** Inline CSS for a node's box (border/background/text) from its style overrides. */
export function boxStyle(s: NodeStyle | undefined): CSSProperties | undefined {
  if (!s) return undefined;
  const css: CSSProperties = {};
  if (s.border) css.borderColor = s.border;
  if (s.background) css.backgroundColor = s.background;
  if (s.text) css.color = s.text;
  if (s.borderPattern) css.borderStyle = s.borderPattern;
  if (s.borderWidth) css.borderWidth = s.borderWidth;
  if (s.bold) css.fontWeight = 700;
  return Object.keys(css).length ? css : undefined;
}

export const hasColors = (s: NodeStyle | undefined) => !!(s?.border || s?.background);

/** Inline SVG style for a connector from its style overrides. */
export function edgeCss(s: EdgeStyle | undefined): CSSProperties | undefined {
  if (!s?.color && !s?.pattern) return undefined;
  return { ...(s.color ? { stroke: s.color } : {}), ...(s.pattern && DASH[s.pattern] ? { strokeDasharray: DASH[s.pattern] } : {}) };
}
