// content.js と popup.js で共有する定数。
// content_scripts / popup いずれも classic script として同一実行コンテキストに
// 読み込まれるため、トップレベルの const は後続スクリプトから参照できる。
// （manifest.json と popup.html で constants.js を先に読み込むこと）
const APPLE_DIFF = Object.freeze({
    // content script ⇄ popup 間のメッセージアクション名
    ACTIONS: Object.freeze({
        GET_STATE: 'getState',
        SET_HIGHLIGHT: 'setHighlight',
        SET_DIFF_ONLY: 'setDiffOnly',
    }),
    // Apple 比較ページの DOM セレクタ（Apple 側の構造変更時はここを更新）
    SELECTORS: Object.freeze({
        ROW: '.compare-row',
        CELL: '.compare-column, .compare-cell',
        // これを含む行は「製品ヘッダー/フッター」扱い: 常に表示し、差分判定しない
        // （モデル選択ドロップダウン・製品画像ギャラリー・末尾の製品画像ブロック）
        VISUAL: 'img, picture, video, select, .gallery-image, .colornav-swatch, .image-block',
        // 画面に見えない、または製品差分ではないテキスト。比較対象から除外する
        // （スクリーンリーダー用テキスト・脚注番号）
        IGNORED_TEXT: '.visuallyhidden, sup.footnote, script, style',
        // CSS 背景画像で描かれるアイコン。テキストが無いのでクラス名で比較する
        ICON: 'figure.image-icon',
    }),
    // content script が付与するクラス名
    CLASSES: Object.freeze({
        HIGHLIGHT: 'apple-diff-view__highlight',             // 差分あり（2機種比較 / 一部の機種だけ異なる）
        HIGHLIGHT_ALL: 'apple-diff-view__highlight-all',     // 3機種以上で全機種が異なる
        ODD_CELL: 'apple-diff-view__odd-cell',               // 一部の機種だけ異なる行の「異なる側」のセル
        HIDDEN: 'apple-diff-view__hidden-row',
    }),
    STYLE_ID: 'apple-diff-view-highlight-style',
    COLORS: Object.freeze({
        DIFF: 'rgba(255, 255, 0, 0.3)',        // 黄: 差分あり / 一部の機種だけ異なる行
        DIFF_ALL: 'rgba(255, 149, 0, 0.28)',   // 橙: 全機種が異なる行
        ODD_CELL: 'rgba(255, 204, 0, 0.6)',    // 濃い黄: 「異なる側」のセル
        ODD_CELL_BORDER: 'rgba(255, 149, 0, 0.9)',
    }),
});
