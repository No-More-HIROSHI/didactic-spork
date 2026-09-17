// 共有定数 (APPLE_DIFF) は constants.js で定義され、manifest の content_scripts で
// constants.js → content.js の順に読み込まれる。
const { ACTIONS, SELECTORS, CLASSES, STYLE_ID, COLORS } = APPLE_DIFF;

const MISSING_ROW_RETRY_DELAY_MS = 100;
const MISSING_ROW_WARNING_MESSAGE = "セレクタにマッチする行が見つかりませんでした。\nHTML構造を確認してください。またはクラス名が変更されていないかご確認ください。";

// 比較テキストから取り除く文字。
// \s は JS では NBSP(U+00A0) や BOM(U+FEFF) も含む。Apple のページは改行位置の制御に
// &nbsp; / U+FEFF / <wbr> / ソフトハイフン等を機種ごとに違う位置へ入れてくるため、
// 空白類とゼロ幅文字をすべて落として「見た目の文字列」だけで比較する。
const STRIP_PATTERN = /[\s\u200B-\u200D\u2060\u00AD]+/g;

let mutationObserver = null;
let isDiffCheckScheduled = false;
let hasLoggedMissingRows = false;
let hasSeenCompareRows = false;
let missingRowWarningTimer = null;

let isHighlightEnabled = true;
let isDiffOnlyMode = false;
let diffStats = { diffCount: 0, diffAllCount: 0, diffPartialCount: 0, columnCount: 0 };

const ensureHighlightStyle = () => {
    if (document.getElementById(STYLE_ID)) {
        return;
    }

    const head = document.head || document.querySelector('head');
    if (!head) {
        console.warn('head 要素が見つからないため、ハイライト用スタイルを挿入できません。');
        return;
    }

    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = [
        `.${CLASSES.HIGHLIGHT} { background-color: ${COLORS.DIFF} !important; }`,
        `.${CLASSES.HIGHLIGHT_ALL} { background-color: ${COLORS.DIFF_ALL} !important; }`,
        `.${CLASSES.ODD_CELL} { background-color: ${COLORS.ODD_CELL} !important; box-shadow: inset 0 0 0 2px ${COLORS.ODD_CELL_BORDER} !important; }`,
        `.${CLASSES.HIDDEN} { display: none !important; }`,
    ].join('\n');
    head.appendChild(style);
};

const normalizeText = (text) => text.replace(STRIP_PATTERN, '');

// セル内の「画面に見えるテキスト」を取り出す。
// スクリーンリーダー用の visuallyhidden（例: 「該当なし」）や脚注番号は、
// 見た目が同じでも機種ごとに中身が変わるため除外する。
const getVisibleText = (cell) => {
    const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
    let text = '';
    let node;

    while ((node = walker.nextNode())) {
        if (!node.parentElement?.closest(SELECTORS.IGNORED_TEXT)) {
            text += node.nodeValue;
        }
    }

    return normalizeText(text);
};

// セルの比較キー。見えるテキスト + CSS 背景アイコンのクラス名（チップ名など、
// テキストを持たないアイコンだけが違う行を拾うため）。
const getCellKey = (cell) => {
    const text = getVisibleText(cell);
    const icons = Array.from(cell.querySelectorAll(SELECTORS.ICON))
        .map(icon => normalizeText(icon.className))
        .join('|');

    return icons ? `${text}#${icons}` : text;
};

// 1 行を分類する純粋関数。DOM は変更しない。
//   kind:
//     'ignore'       : 比較セルが 1 つ以下 → 対象外
//     'visual'       : 製品画像・ドロップダウン・空の行 → 常に表示、差分判定しない
//     'same'         : 全セル同一 → 差分のみ表示モードで非表示候補
//     'diff'         : 2 機種比較で差分あり
//     'diff-all'     : 3 機種以上で全機種が異なる
//     'diff-partial' : 3 機種以上で一部の機種だけ異なる（oddCells に「異なる側」のセル）
const classifyRow = (row) => {
    const cells = Array.from(row.querySelectorAll(SELECTORS.CELL));

    if (cells.length <= 1) {
        return { kind: 'ignore', cells, oddCells: [] };
    }

    if (cells.some(cell => cell.querySelector(SELECTORS.VISUAL))) {
        return { kind: 'visual', cells, oddCells: [] };
    }

    const keys = cells.map(getCellKey);

    if (keys.every(key => key === '')) {
        return { kind: 'visual', cells, oddCells: [] };
    }

    const counts = new Map();
    keys.forEach(key => counts.set(key, (counts.get(key) ?? 0) + 1));

    if (counts.size === 1) {
        return { kind: 'same', cells, oddCells: [] };
    }

    if (cells.length <= 2) {
        return { kind: 'diff', cells, oddCells: [] };
    }

    if (counts.size === cells.length) {
        return { kind: 'diff-all', cells, oddCells: [] };
    }

    // 多数派（同じ値を持つセルが最も多いグループ）以外を「異なる側」として強調する。
    // 2:2 のように多数派が決まらない場合は強調しない。
    const majoritySize = Math.max(...counts.values());
    const oddCells = cells.filter((_, index) => counts.get(keys[index]) < majoritySize);

    return { kind: 'diff-partial', cells, oddCells };
};

const clearRowMarks = (row, cells) => {
    row.classList.remove(CLASSES.HIGHLIGHT, CLASSES.HIGHLIGHT_ALL, CLASSES.HIDDEN);
    cells.forEach(cell => cell.classList.remove(CLASSES.ODD_CELL));
};

const highlightComparisonDifferences = () => {
    ensureHighlightStyle();

    const rows = document.querySelectorAll(SELECTORS.ROW);

    if (rows.length === 0) {
        scheduleMissingRowWarning();
        return;
    }

    cancelMissingRowWarning();
    hasSeenCompareRows = true;
    hasLoggedMissingRows = false;

    const stats = { diffCount: 0, diffAllCount: 0, diffPartialCount: 0, columnCount: 0 };

    rows.forEach((row) => {
        const { kind, cells, oddCells } = classifyRow(row);

        clearRowMarks(row, cells);

        if (kind !== 'ignore' && kind !== 'visual') {
            stats.columnCount = Math.max(stats.columnCount, cells.length);
        }

        switch (kind) {
            case 'diff':
                stats.diffCount++;
                row.classList.toggle(CLASSES.HIGHLIGHT, isHighlightEnabled);
                break;

            case 'diff-all':
                stats.diffCount++;
                stats.diffAllCount++;
                row.classList.toggle(CLASSES.HIGHLIGHT_ALL, isHighlightEnabled);
                break;

            case 'diff-partial':
                stats.diffCount++;
                stats.diffPartialCount++;
                row.classList.toggle(CLASSES.HIGHLIGHT, isHighlightEnabled);
                oddCells.forEach(cell => cell.classList.toggle(CLASSES.ODD_CELL, isHighlightEnabled));
                break;

            case 'same':
                row.classList.toggle(CLASSES.HIDDEN, isHighlightEnabled && isDiffOnlyMode);
                break;

            default: // 'visual' / 'ignore' → 常に表示
        }
    });

    diffStats = stats;
};

// 行が見つからない場合の警告。ページ描画が間に合っていないだけのことがあるため、
// 一度だけ猶予を置いて再確認し、それでも無ければ 1 度だけ警告する。
// 行が遅れて出現した場合の再描画は MutationObserver に任せる。
const scheduleMissingRowWarning = () => {
    if (hasSeenCompareRows || hasLoggedMissingRows || missingRowWarningTimer) {
        return;
    }

    missingRowWarningTimer = setTimeout(() => {
        missingRowWarningTimer = null;

        if (hasSeenCompareRows || document.querySelector(SELECTORS.ROW)) {
            return;
        }

        console.warn(MISSING_ROW_WARNING_MESSAGE);
        hasLoggedMissingRows = true;
    }, MISSING_ROW_RETRY_DELAY_MS);
};

const cancelMissingRowWarning = () => {
    if (missingRowWarningTimer) {
        clearTimeout(missingRowWarningTimer);
        missingRowWarningTimer = null;
    }
};

const scheduleHighlightDifferences = () => {
    if (isDiffCheckScheduled) {
        return;
    }

    isDiffCheckScheduled = true;

    requestAnimationFrame(() => {
        isDiffCheckScheduled = false;
        highlightComparisonDifferences();
    });
};

const findCompareRowFromNode = (node) => {
    if (!node) {
        return null;
    }

    if (node.nodeType === Node.ELEMENT_NODE) {
        return node.closest(SELECTORS.ROW);
    }

    return node.parentElement?.closest(SELECTORS.ROW) ?? null;
};

const nodeContainsCompareRow = (node) => {
    if (!node) {
        return false;
    }

    if (node.nodeType === Node.ELEMENT_NODE) {
        return node.matches(SELECTORS.ROW) || Boolean(node.querySelector(SELECTORS.ROW));
    }

    if (node.nodeType === Node.DOCUMENT_FRAGMENT_NODE) {
        return Array.from(node.childNodes).some(child => nodeContainsCompareRow(child));
    }

    return false;
};

const handleMutations = (mutationsList) => {
    const hasRelevantMutation = mutationsList.some((mutation) => {
        if (findCompareRowFromNode(mutation.target)) {
            return true;
        }

        return Array.from(mutation.addedNodes).some(nodeContainsCompareRow)
            || Array.from(mutation.removedNodes).some(nodeContainsCompareRow);
    });

    if (hasRelevantMutation) {
        scheduleHighlightDifferences();
    }
};

const startObservingComparisonRows = () => {
    if (!document.body) {
        console.warn('document.body がまだ利用できないため、MutationObserver の設定を後で再試行します。');
        requestAnimationFrame(startObservingComparisonRows);
        return;
    }

    if (mutationObserver) {
        mutationObserver.disconnect();
    }

    mutationObserver = new MutationObserver(handleMutations);
    mutationObserver.observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true,
    });
};

const initializeDiffHighlighting = () => {
    highlightComparisonDifferences();
    startObservingComparisonRows();
};

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initializeDiffHighlighting);
} else {
    initializeDiffHighlighting();
}

const getState = () => ({ ...diffStats, isHighlightEnabled, isDiffOnlyMode });

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    switch (message.action) {
        case ACTIONS.GET_STATE:
            sendResponse(getState());
            break;

        case ACTIONS.SET_HIGHLIGHT:
            isHighlightEnabled = message.value;
            if (!isHighlightEnabled) {
                isDiffOnlyMode = false;
            }
            highlightComparisonDifferences();
            sendResponse(getState());
            break;

        case ACTIONS.SET_DIFF_ONLY:
            if (isHighlightEnabled) {
                isDiffOnlyMode = message.value;
                highlightComparisonDifferences();
            }
            sendResponse(getState());
            break;

        default:
            sendResponse({ error: 'unknown action' });
    }
});
