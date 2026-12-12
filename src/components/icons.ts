/**
 * Every icon the app uses, by role. All come from the Solar set through
 * unplugin-icons; nothing else draws UI icons. Brand marks, which Solar does
 * not have, come from Simple Icons and are kept apart in `brands`.
 */
import star from "~icons/solar/star-linear"
import addCircle from "~icons/solar/add-circle-linear"
import altArrowDown from "~icons/solar/alt-arrow-down-linear"
import altArrowRight from "~icons/solar/alt-arrow-right-linear"
import arrowDown from "~icons/solar/arrow-down-linear"
import arrowRightUp from "~icons/solar/arrow-right-up-linear"
import arrowUp from "~icons/solar/arrow-up-linear"
import checkCircle from "~icons/solar/check-circle-linear"
import clipboardText from "~icons/solar/clipboard-text-linear"
import closeCircle from "~icons/solar/close-circle-linear"
import code from "~icons/solar/code-linear"
import codeSquare from "~icons/solar/code-square-linear"
import command from "~icons/solar/command-linear"
import copy from "~icons/solar/copy-linear"
import dangerTriangle from "~icons/solar/danger-triangle-linear"
import database from "~icons/solar/database-linear"
import documentAdd from "~icons/solar/document-add-linear"
import download from "~icons/solar/download-linear"
import eye from "~icons/solar/eye-linear"
import eyeClosed from "~icons/solar/eye-closed-linear"
import filter from "~icons/solar/filter-linear"
import folderPlus from "~icons/solar/folder-plus-linear"
import folderCode from "~icons/solar/folder-code-linear"
import minus from "~icons/solar/minus-linear"
import folder from "~icons/solar/folder-linear"
import folderOpen from "~icons/solar/folder-open-linear"
import history from "~icons/solar/history-linear"
import infoCircle from "~icons/solar/info-circle-linear"
import key from "~icons/solar/key-minimalistic-linear"
import layers from "~icons/solar/layers-minimalistic-linear"
import link from "~icons/solar/link-minimalistic-2-linear"
import listCheck from "~icons/solar/list-check-linear"
import lock from "~icons/solar/lock-keyhole-linear"
import magnifer from "~icons/solar/magnifer-linear"
import menuDots from "~icons/solar/menu-dots-linear"
import monitor from "~icons/solar/monitor-linear"
import moon from "~icons/solar/moon-linear"
import pen from "~icons/solar/pen-2-linear"
import pin from "~icons/solar/pin-linear"
import play from "~icons/solar/play-bold"
import plug from "~icons/solar/plug-circle-linear"
import programming from "~icons/solar/programming-linear"
import refresh from "~icons/solar/refresh-linear"
import server from "~icons/solar/server-square-linear"
import shieldCheck from "~icons/solar/shield-check-linear"
import sidebar from "~icons/solar/sidebar-minimalistic-linear"
import sortHorizontal from "~icons/solar/sort-horizontal-linear"
import stopCircle from "~icons/solar/stop-circle-linear"
import structure from "~icons/solar/structure-linear"
import sun from "~icons/solar/sun-linear"
import table from "~icons/solar/table-linear"
import tagList from "~icons/solar/list-linear"
import trash from "~icons/solar/trash-bin-minimalistic-linear"
import tuning from "~icons/solar/tuning-2-linear"
import undo from "~icons/solar/undo-left-linear"
import widget from "~icons/solar/widget-2-linear"
import hashtag from "~icons/solar/hashtag-linear"
import fn from "~icons/solar/code-2-linear"
import columns from "~icons/solar/sort-vertical-linear"
import sortAsc from "~icons/solar/sort-from-bottom-to-top-linear"
import sortDesc from "~icons/solar/sort-from-top-to-bottom-linear"
import keyboard from "~icons/solar/keyboard-linear"
import bolt from "~icons/solar/bolt-linear"
import maximize from "~icons/solar/maximize-square-linear"
import checkMark from "~icons/solar/check-linear"
import folder2 from "~icons/solar/folder-2-linear"
import gallery from "~icons/solar/gallery-linear"
import globe from "~icons/solar/global-linear"
import upload from "~icons/solar/upload-minimalistic-linear"
import instagram from "~icons/simple-icons/instagram"
import x from "~icons/simple-icons/x"
import youtube from "~icons/simple-icons/youtube"

export const icons = {
  star,
  add: addCircle,
  chevronDown: altArrowDown,
  chevronRight: altArrowRight,
  arrowDown,
  arrowUp,
  openLink: arrowRightUp,
  check: checkCircle,
  clipboard: clipboardText,
  close: closeCircle,
  ddl: code,
  console: codeSquare,
  command,
  copy,
  warning: dangerTriangle,
  database,
  newConsole: documentAdd,
  download,
  show: eye,
  hide: eyeClosed,
  filter,
  queries: folderCode,
  newFolder: folderPlus,
  collapse: minus,
  schema: folder,
  schemaOpen: folderOpen,
  history,
  info: infoCircle,
  primaryKey: key,
  materializedView: layers,
  foreignKey: link,
  enum: listCheck,
  readOnly: lock,
  search: magnifer,
  more: menuDots,
  systemTheme: monitor,
  dark: moon,
  edit: pen,
  pin,
  run: play,
  connect: plug,
  function: programming,
  refresh,
  connection: server,
  ssl: shieldCheck,
  sidebar,
  columns: sortHorizontal,
  cancel: stopCircle,
  structure,
  light: sun,
  table,
  list: tagList,
  delete: trash,
  tuning,
  discard: undo,
  view: widget,
  sequence: hashtag,
  procedure: fn,
  reorder: columns,
  sortAsc,
  sortDesc,
  keyboard,
  explain: bolt,
  expand: maximize,
  checkMark,
  project: folder2,
  image: gallery,
  url: globe,
  upload
} as const

export type IconName = keyof typeof icons

export const brands = { x, instagram, youtube } as const
