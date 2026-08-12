// [BUG FIX] グローバル変数を let で宣言
    let currentEditId = null;

    let state = {
        participants: [], matches: [], history: [], storageVersion: 91,
        tournaments: [],
        currentTournament: 1,
        settings: { targetMatches: 0, tagCount: 6, finalThresh: 4,
            rankTarget: 'student',
            rankCriteria: ['wins','streak','h2h','omw'],
            allowRematch: false,
            useTables: false,
            awardEventName: '',
            awardOrganizerName: '',
            winDiffWeight: 800000,    // 勝利数差の重み（差²に掛ける）
            mixedTypePenalty: 200000, // 子供同士・大人同士を優先するペナルティ
        },
        uiState: { regTag: null, editTag: null, editId: null, callId: null, selectedIds: [], rankTab: 'current' }
    };
    let batchSuggested = [];
    const STORAGE_KEY = 'tournament_day_gunslinger_v1';

    function importSharedRoster() {
        if (state.participants.length || state.matches.length || state.history.length) return;
        let shared = null;
        try {
            shared = window.TamapokeSharedRoster
                ? (window.TamapokeSharedRoster.fromLocation() || window.TamapokeSharedRoster.load())
                : JSON.parse(localStorage.getItem('tamapoke_tournament_day_roster_v1'));
        } catch (_) {}
        if (!shared || !Array.isArray(shared.players)) return;
        shared.players.forEach((source, index) => {
            const name = normalizeDisplayText(source.name);
            if (!name || state.participants.some(p => p.name === name)) return;
            state.participants.push({
                id: `shared-${Date.now()}-${index}`, name,
                type: source.type === 'adult' ? 'adult' : 'student',
                familyTag: source.familyTag ? normalizeDisplayText(source.familyTag) : null,
                status: 'waiting', wins: 0, matches: 0, draws: 0,
                currentStreak: 0, maxStreak: 0, waitOrder: Date.now() + index,
                lastOpponentId: null
            });
        });
        if (state.participants.length) save();
    }
    let storageWarningShown = false;

    function warnStorageUnavailable() {
        if (storageWarningShown) return;
        storageWarningShown = true;
        alert('この端末では大会データを保存できない可能性があります。通常のSafariで開き、空き容量とWebサイトデータの設定を確認してください。');
    }

    function save() {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
        } catch (err) {
            warnStorageUnavailable();
        }
    }
    function load() {
        let saved = null;
        try {
            saved = localStorage.getItem(STORAGE_KEY);
        } catch (err) {
            warnStorageUnavailable();
        }
        // v93以前の旧データは引き継がない（テストデータ混入防止・クリーンスタート）
        // 大会間の引継ぎはCSVエクスポート→インポートで行う
        if (saved) {
            try {
                const parsed = JSON.parse(saved);
                if (!parsed || !Array.isArray(parsed.participants) || !Array.isArray(parsed.matches) || !Array.isArray(parsed.history)) {
                    throw new Error('保存データの形式が正しくありません');
                }
                state = parsed;
            } catch (err) {
                alert('保存データが壊れているため、新しい大会データで起動します。必要であればバックアップJSONから復元してください。');
                initDefault();
            }
        } else {
            initDefault();
        }
        if (!state.uiState) state.uiState = {};
        if (!state.uiState.selectedIds) state.uiState.selectedIds = [];
        if (!state.uiState.rankTab)     state.uiState.rankTab = 'current';
        if (!state.settings)            state.settings = {};
        if (state.settings.targetMatches === undefined) state.settings.targetMatches = 0;
        if (state.settings.tagCount      === undefined) state.settings.tagCount = 6;
        if (state.settings.finalThresh   === undefined) state.settings.finalThresh = 4;
        if (!state.settings.rankTarget)   state.settings.rankTarget = 'student';
        if (!state.settings.rankCriteria) state.settings.rankCriteria = ['wins','streak','h2h','omw'];
        if (state.settings.winDiffWeight    === undefined) state.settings.winDiffWeight    = 800000;
        if (state.settings.mixedTypePenalty === undefined) state.settings.mixedTypePenalty = 200000;
        if (state.settings.allowRematch     === undefined) state.settings.allowRematch     = false;
        if (state.settings.useTables        === undefined) state.settings.useTables        = false;
        state.settings.eventName = state.settings.eventName ? normalizeDisplayText(state.settings.eventName) : '';
        state.settings.postTitle = state.settings.postTitle ? normalizeDisplayText(state.settings.postTitle) : '';
        state.settings.awardEventName = state.settings.awardEventName ? normalizeDisplayText(state.settings.awardEventName) : '';
        state.settings.awardOrganizerName = state.settings.awardOrganizerName ? normalizeDisplayText(state.settings.awardOrganizerName) : '';
        state.settings.publicResultUrl = state.settings.publicResultUrl ? normalizeDisplayText(state.settings.publicResultUrl) : '';
        state.settings.lastNetlifyZipName = state.settings.lastNetlifyZipName ? normalizeDisplayText(state.settings.lastNetlifyZipName) : '';
        state.settings.tableNames = Array.isArray(state.settings.tableNames)
            ? state.settings.tableNames.map(normalizeDisplayText).filter(Boolean)
            : [];
        if (!state.tournaments)         state.tournaments = [];
        if (!state.currentTournament)   state.currentTournament = 1;
        state.participants.forEach(p => {
            normalizePlayerRecord(p);
            if (p.draws === undefined) p.draws = 0;
        });
        state.tournaments.forEach(t => (t.results || []).forEach(r => { r.name = normalizeDisplayText(r.name); }));
        importSharedRoster();
        buildTagSelectors();
        renderAll();
    }

    function initDefault() {
        state.participants = [];
        save();
    }

    // ── 大会終了・通算管理 ────────────────────────────────────
    // メンバーは毎回変わる。同名 = 同一人物として通算を集計。
    // 名前で過去大会の通算成績を集計
    function getCareerByName(name) {
        let wins = 0, matches = 0, draws = 0, maxStreak = 0, count = 0;
        state.tournaments.forEach(t => {
            const r = t.results.find(r => r.name === name);
            if (r) {
                wins += r.wins || 0;
                matches += r.matches || 0;
                draws += r.draws || 0;
                maxStreak = Math.max(maxStreak, r.maxStreak || 0);
                count++;
            }
        });
        return { wins, matches, draws, losses: Math.max(0, matches - wins - draws), maxStreak, count };
    }

    // 通算ヘルパー（今回 + 過去合計、名前ベース）
    // 方針 v90:
    //   1. 同タグ(家族)は除外
    //   2. B案ストッパー: 2勝差以上→大人投入 / 1勝差以内接戦→子供同士直接対決優先 / 混戦→子供総当たり優先
    //   3. 大人も子供と同じ待機ルール（組み合わせの優先度のみストッパーロジックで変わる）
    //   4. 再戦抑制強化: 対戦回数が増えるほど累乗でペナルティ増加
    //   5. 試合数平準化強化

    function getPairBlockReasons(p1, p2, options = {}) {
        const reasons = [];
        if (!p1 || !p2) return ['参加者が見つかりません'];
        if (p1.status !== 'waiting') reasons.push(`${p1.name}が待機中ではありません`);
        if (p2.status !== 'waiting') reasons.push(`${p2.name}が待機中ではありません`);
        if (p1.familyTag && p1.familyTag === p2.familyTag) reasons.push(`同じ家族タグ（${p1.familyTag}）`);
        const h2h = headToHeadCount(p1.id, p2.id);
        if (!options.ignoreRematch && !state.settings.allowRematch && h2h >= 1) reasons.push(`再戦なし設定で対戦済み（${h2h}回）`);
        if (!options.ignoreRecent && p1.lastOpponentId === p2.id && p2.lastOpponentId === p1.id) reasons.push('直前の対戦相手');
        return reasons;
    }

    function getPairBaseScore(p1, p2, options = {}) {
        if (!p1 || !p2) return Infinity;
        if (getPairBlockReasons(p1, p2, options).length) return Infinity;
        const winDiff = Math.abs(totalWins(p1) - totalWins(p2));
        let score = winDiff * winDiff * (state.settings.winDiffWeight || 800000);
        if (p1.type !== p2.type) score += (state.settings.mixedTypePenalty || 200000);
        return score;
    }

    function makePairKey(id1, id2) {
        return [id1, id2].sort().join('__');
    }

    function getMaxTables() {
        if (!usesTableGuidance()) return 0;
        return Math.max(0, parseInt(state.settings.maxTables, 10) || 0);
    }

    function usesTableGuidance() {
        return !!state.settings.useTables;
    }

    function getTableLabel(tableIndex) {
        const idx = Number.isInteger(tableIndex) && tableIndex >= 0 ? tableIndex : 0;
        const names = Array.isArray(state.settings.tableNames) ? state.settings.tableNames : [];
        return names[idx] || `${idx + 1}番卓`;
    }

    function getTableTitle(tableIndex) {
        const idx = Number.isInteger(tableIndex) && tableIndex >= 0 ? tableIndex : 0;
        return `${idx + 1}番卓`;
    }

    function getTableHistoryPrefix(entry) {
        if (!entry || (!Number.isInteger(entry.tableIndex) && !entry.tableLabel)) return '';
        return `${escapeHtml(entry.tableLabel || getTableLabel(entry.tableIndex))} / `;
    }

    function getMatchTableIndex(match, fallbackIndex = 0) {
        return Number.isInteger(match?.tableIndex) && match.tableIndex >= 0
            ? match.tableIndex
            : fallbackIndex;
    }

    function getUsedTableIndices() {
        const used = new Set();
        if (!usesTableGuidance()) return used;
        state.matches.forEach((m, idx) => used.add(getMatchTableIndex(m, idx)));
        return used;
    }

    function getAvailableTableIndices(count) {
        const needed = Math.max(0, count || 0);
        const maxTables = getMaxTables();
        const used = getUsedTableIndices();
        const indices = [];

        if (maxTables > 0) {
            for (let i = 0; i < maxTables && indices.length < needed; i++) {
                if (!used.has(i)) indices.push(i);
            }
            return indices;
        }

        for (let i = 0; indices.length < needed; i++) {
            if (!used.has(i)) indices.push(i);
        }
        return indices;
    }

    function reserveTableIndex(preferredIndex) {
        const maxTables = getMaxTables();
        const used = getUsedTableIndices();
        if (Number.isInteger(preferredIndex) && preferredIndex >= 0 && !used.has(preferredIndex) &&
            (maxTables === 0 || preferredIndex < maxTables)) {
            return preferredIndex;
        }
        const available = getAvailableTableIndices(1);
        return available.length ? available[0] : null;
    }

    function getManualTableIndex() {
        if (!usesTableGuidance()) return null;
        const available = getAvailableTableIndices(1);
        return available.length ? available[0] : null;
    }

    function normalizeManualSelection() {
        if (!state.uiState) state.uiState = {};
        const before = (state.uiState.selectedIds || []).join('|');
        const waitingIds = new Set(state.participants.filter(p => p.status === 'waiting').map(p => p.id));
        state.uiState.selectedIds = [...new Set(state.uiState.selectedIds || [])]
            .filter(id => waitingIds.has(id))
            .slice(0, 2);
        return before !== state.uiState.selectedIds.join('|');
    }

    function syncManualSelectionUI() {
        const changed = normalizeManualSelection();
        const count = state.uiState.selectedIds.length;
        const bar = document.getElementById('manual-bar');
        const countEl = document.getElementById('sel-count');
        const tableEl = document.getElementById('manual-table-label');
        const startBtn = document.getElementById('manual-start-btn');
        if (bar) bar.style.display = count ? 'block' : 'none';
        if (countEl) countEl.innerText = count;
        if (tableEl) {
            const tableIndex = getManualTableIndex();
            tableEl.style.display = count && usesTableGuidance() ? 'block' : 'none';
            tableEl.textContent = tableIndex === null ? '案内先: 空き卓なし' : `案内先: ${getTableLabel(tableIndex)}`;
        }
        if (startBtn) {
            const noTable = count === 2 && usesTableGuidance() && getManualTableIndex() === null;
            startBtn.disabled = noTable;
            startBtn.style.opacity = noTable ? '0.45' : '1';
        }
        return changed;
    }

    function buildMatchingDiagnostics(sets) {
        normalizeManualSelection();
        const waiters = state.participants.filter(p => p.status === 'waiting');
        const selectedIds = new Set(sets.flatMap(s => [s.p1.id, s.p2.id]));
        const unmatched = waiters.filter(p => !selectedIds.has(p.id));
        const playablePairs = [];

        for (let i = 0; i < waiters.length; i++) {
            for (let j = i + 1; j < waiters.length; j++) {
                const p1 = waiters[i], p2 = waiters[j];
                if (getPairBlockReasons(p1, p2).length) continue;
                playablePairs.push({
                    p1, p2,
                    key: makePairKey(p1.id, p2.id),
                    baseScore: getPairBaseScore(p1, p2)
                });
            }
        }

        const chosenKeys = new Set(sets.map(s => makePairKey(s.p1.id, s.p2.id)));
        const chosenScores = sets.map(s => getPairBaseScore(s.p1, s.p2)).filter(Number.isFinite);
        const minChosenScore = chosenScores.length ? Math.min(...chosenScores) : Infinity;
        const sameRankAlternatives = playablePairs.filter(p => !chosenKeys.has(p.key) && p.baseScore === minChosenScore);
        const selected = state.uiState.selectedIds.map(id => state.participants.find(p => p.id === id)).filter(Boolean);

        return { waiters, unmatched, sameRankAlternatives, selected };
    }

    function renderMatchingDiagnostics(sets) {
        const d = buildMatchingDiagnostics(sets);
        if (d.waiters.length < 2) return '';

        const randomText = d.sameRankAlternatives.length > 0
            ? `更新で変わる可能性あり。同条件の別候補が${d.sameRankAlternatives.length}組あります。`
            : '更新しても変わりにくい状態です。勝利数差・種別・除外条件で最優先案がほぼ固定されています。';

        const selectedNote = d.selected.length === 2
            ? (() => {
                const [p1, p2] = d.selected;
                const strictReasons = getPairBlockReasons(p1, p2);
                if (strictReasons.length) return `選択中: ${p1.name} vs ${p2.name} は自動では組まれません（${strictReasons.join(' / ')}）。`;
                const inProposal = sets.some(s => makePairKey(s.p1.id, s.p2.id) === makePairKey(p1.id, p2.id));
                if (inProposal) return `選択中: ${p1.name} vs ${p2.name} は現在の推奨案に含まれています。`;
                return `選択中: ${p1.name} vs ${p2.name} は組めますが、全体最適では別案が優先されています（この組の基礎点 ${Math.round(getPairBaseScore(p1, p2)).toLocaleString()}）。`;
            })()
            : '';

        const unmatchedNote = d.unmatched.length
            ? `今回入らない人: ${d.unmatched.map(p => `${p.name}(${totalWins(p)}勝)`).join('、')}`
            : '';

        return `<div class="card" style="padding:12px 14px;margin:0 0 12px;background:#f8fbfa;border:1px solid #dbe6e1;color:#40504c;">
            <div style="font-weight:900;font-size:14px;margin-bottom:6px;">マッチング診断</div>
            <div style="font-size:12px;line-height:1.6;">${escapeHtml(randomText)}</div>
            ${selectedNote ? `<div style="font-size:12px;line-height:1.6;margin-top:4px;">${escapeHtml(selectedNote)}</div>` : ''}
            ${unmatchedNote ? `<div style="font-size:12px;line-height:1.6;margin-top:4px;color:#b45309;">${escapeHtml(unmatchedNote)}</div>` : ''}
        </div>`;
    }

    function solvePairings() {
        const waiters = state.participants.filter(p => p.status === 'waiting');
        if (waiters.length < 2) return [];

        const sq = state.settings;
        const winDiffW    = sq.winDiffWeight    || 800000;
        const mixedTypeP  = sq.mixedTypePenalty || 200000;

        // ── ペアのスコアリング ─────────────────────────────────
        // 除外条件: ①同タグ ②再戦済み ③直前の相手
        // スコア（低いほど優先）:
        //   勝利数差² × winDiffW    … 同勝利数同士を強く優先
        //   + mixedTypeP (異種別)   … 子供同士・大人同士を優先
        //   + 微小ランダム           … 同スコア時のバリエーション
        const allPairs = [];
        for (let i = 0; i < waiters.length; i++) {
            for (let j = i + 1; j < waiters.length; j++) {
                const p1 = waiters[i], p2 = waiters[j];

                // 除外①: 同タグ（家族）
                if (p1.familyTag && p1.familyTag === p2.familyTag) continue;

                // 除外②: 再戦済み
                const h2hCount = headToHeadCount(p1.id, p2.id);
                if (!sq.allowRematch && h2hCount >= 1) continue;

                // 除外③: 直前の相手
                if (p1.lastOpponentId === p2.id && p2.lastOpponentId === p1.id) continue;

                // スコア計算
                const winDiff = Math.abs(totalWins(p1) - totalWins(p2));
                let score = winDiff * winDiff * winDiffW;

                // 異種別ペナルティ（子供同士・大人同士を優先）
                if (p1.type !== p2.type) score += mixedTypeP;

                // 微小ランダム（同スコア時のバリエーション）
                score += Math.random() * 500;

                allPairs.push({ p1, p2, score, isRecent: false, role1: '', role2: '', h2hCount });
            }
        }

        allPairs.sort((a, b) => a.score - b.score);

        // ── 全体最適マッチング（ビットDP）──────────────────────
        let result = _solveOptimalPairings(waiters, allPairs);

        // ── フォールバック（除外条件で組めない人が残った場合）──
        // 同タグ以外の制約を緩めて救済（再戦・直前相手OK）
        const usedIds = new Set(result.flatMap(p => [p.p1.id, p.p2.id]));
        const unmatched = waiters.filter(p => !usedIds.has(p.id));
        if (unmatched.length >= 2) {
            const fallback = [];
            for (let i = 0; i < unmatched.length; i++) {
                for (let j = i + 1; j < unmatched.length; j++) {
                    const p1 = unmatched[i], p2 = unmatched[j];
                    if (p1.familyTag && p1.familyTag === p2.familyTag) continue;
                    const h2h = headToHeadCount(p1.id, p2.id);
                    const isRecentPair = p1.lastOpponentId === p2.id && p2.lastOpponentId === p1.id;
                    const winDiff = Math.abs(totalWins(p1) - totalWins(p2));
                    const typePen = p1.type !== p2.type ? 1 : 0;
                    // フォールバックスコア: 勝利数差 + 再戦回数 + 直前ペア + 異種別
                    const fbScore = winDiff + h2h * 5 + (isRecentPair ? 3 : 0) + typePen;
                    fallback.push({ p1, p2, score: fbScore, isRecent: isRecentPair, role1: '', role2: '', h2hCount: h2h });
                }
            }
            fallback.sort((a, b) => a.score - b.score);
            const usedFb = new Set(usedIds);
            fallback.forEach(p => {
                if (!usedFb.has(p.p1.id) && !usedFb.has(p.p2.id)) {
                    result.push(p); usedFb.add(p.p1.id); usedFb.add(p.p2.id);
                }
            });
        }

        const visibleResult = usesTableGuidance()
            ? (() => {
                const availableTables = getAvailableTableIndices(result.length);
                return result.slice(0, availableTables.length).map((pair, idx) =>
                    Object.assign({}, pair, { tableIndex: availableTables[idx] })
                );
            })()
            : result;
        batchSuggested = visibleResult;
        return visibleResult;
    }

    // ── 全体最適マッチング（最小重みビットDP）──────────────────
    // dp[mask] = maskに含まれる人を全員マッチする最小合計スコア
    function _solveOptimalPairings(waiters, allPairs) {
        const n = waiters.length;
        if (n < 2) return [];

        const idxMap = new Map(waiters.map((p, i) => [p.id, i]));
        const INF = 1e18;
        const scoreMatrix = Array.from({length: n}, () => new Array(n).fill(INF));
        const pairMap = new Map();
        allPairs.forEach(pair => {
            const i = idxMap.get(pair.p1.id), j = idxMap.get(pair.p2.id);
            if (i === undefined || j === undefined) return;
            const lo = Math.min(i,j), hi = Math.max(i,j);
            if (pair.score < scoreMatrix[lo][hi]) {
                scoreMatrix[lo][hi] = scoreMatrix[hi][lo] = pair.score;
                pairMap.set(lo+'_'+hi, pair);
            }
        });

        const full = (1 << n) - 1;
        const dp   = new Float64Array(1 << n).fill(INF);
        const from = new Int32Array(1 << n).fill(-1);
        dp[full] = 0;

        for (let mask = full; mask > 0; mask--) {
            if (dp[mask] === INF) continue;
            let first = -1;
            for (let k = 0; k < n; k++) { if (mask & (1<<k)) { first = k; break; } }
            if (first === -1) continue;
            for (let k = first+1; k < n; k++) {
                if (!(mask & (1<<k))) continue;
                const s = scoreMatrix[first][k];
                if (s === INF) continue;
                const next = mask ^ (1<<first) ^ (1<<k);
                const ns = dp[mask] + s;
                if (ns < dp[next]) { dp[next] = ns; from[next] = (first<<16)|k; }
            }
        }

        // 偶数人数なら dp[0]、奇数なら popcount=1 のmaskから最良を選ぶ
        let bestMask = 0;
        if (dp[0] >= INF) {
            let best = INF;
            for (let mask = 1; mask <= full; mask++) {
                let pc=0, m=mask; while(m){pc+=m&1;m>>=1;}
                if (pc===1 && dp[mask]<best) { best=dp[mask]; bestMask=mask; }
            }
        }

        const result = [];
        let cur = bestMask;
        while (cur !== full) {
            const enc = from[cur]; if (enc===-1) break;
            const lo=(enc>>16)&0xFFFF, hi=enc&0xFFFF;
            const pair=pairMap.get(lo+'_'+hi); if (pair) result.push(pair);
            cur ^= (1<<lo)^(1<<hi);
        }
        return result;
    }
        // ── タグ管理（動的拡張・最大50組） ──────────────────────────
    // タグ列挙: A,B,..Z,AA,AB,...AX (50個)
    function genTagLabel(n) {
        // n: 0-based index
        if (n < 26) return String.fromCharCode(65 + n);
        const n2 = n - 26;
        return 'A' + String.fromCharCode(65 + n2);
    }
    function getAvailableTags() {
        const count = state.settings.tagCount || 6; // デフォルトA〜F
        const tags = [];
        for (let i = 0; i < count; i++) tags.push(genTagLabel(i));
        return tags;
    }
    function addTag() {
        const cur = state.settings.tagCount || 6;
        if (cur >= 50) { alert('タグは最大50組までです'); return; }
        state.settings.tagCount = cur + 1;
        save();
        buildTagSelectors();
        syncSettingsUI();
    }

    function buildTagSelectors() {
        const tags = getAvailableTags();
        ['reg-tag-selector', 'edit-tag-selector'].forEach(id => {
            const el = document.getElementById(id);
            if (!el) return;
            el.innerHTML = '';
            tags.forEach(char => {
                const div = document.createElement('div');
                div.className = 'tag-opt';
                div.textContent = char;
                div.onclick = () => id.startsWith('reg') ? setRegTag(div, char) : setEditTag(div, char);
                el.appendChild(div);
            });
            // ＋追加ボタン（reg側のみ表示）
            if (id === 'reg-tag-selector') {
                const addBtn = document.createElement('div');
                addBtn.className = 'tag-opt';
                addBtn.textContent = '＋';
                addBtn.title = 'タグを追加';
                addBtn.style.background = '#f0f4ff';
                addBtn.style.color = 'var(--primary)';
                addBtn.style.fontSize = '22px';
                addBtn.onclick = addTag;
                el.appendChild(addBtn);
            }
        });
    }

    function showView(v) {
        document.querySelectorAll('.view-section').forEach(s => s.classList.remove('active'));
        document.getElementById(v).classList.add('active');
        document.querySelectorAll('.nav-item').forEach(n => {
            n.classList.toggle('active', n.getAttribute('onclick').includes(v));
        });
        window.scrollTo(0, 0);
        // 案内タブに戻った時は必ずペア案を再計算
        if (v === 'view-home') { renderAll(); }
        else if (v === 'view-settings') { renderAll(); syncSettingsUI(); }
        else if (v === 'view-results') { renderAll(); syncSettingsUI(); }
        else { renderAll(); }
    }

    function openSwissMode() {
        if (!state.participants.length) {
            alert('先に設定タブの参加者登録から参加者を登録してください。');
            showView('view-settings');
            return;
        }
        const roster = {
            version: 1,
            updatedAt: new Date().toISOString(),
            eventName: state.settings.eventName || 'たまぽけ',
            players: state.participants.map(p => ({
                id: String(p.id), name: p.name, reading: '',
                type: p.type === 'adult' ? 'adult' : 'student',
                familyTag: p.familyTag || null
            }))
        };
        if (!window.TamapokeSharedRoster) {
            alert('スイスモードの読み込み準備に失敗しました。ページを再読み込みしてください。');
            return;
        }
        window.TamapokeSharedRoster.save(roster.players);
        location.href = '../swiss.html?mode=shared' + window.TamapokeSharedRoster.toHash(roster);
    }

    function setRegTag(el, t) {
        state.uiState.regTag = (state.uiState.regTag === t) ? null : t;
        document.querySelectorAll('#reg-tag-selector .tag-opt').forEach(opt => {
            opt.classList.toggle('active', opt.textContent === state.uiState.regTag);
        });
    }
    function setEditTag(el, t) {
        state.uiState.editTag = (state.uiState.editTag === t) ? null : t;
        document.querySelectorAll('#edit-tag-selector .tag-opt').forEach(opt => {
            opt.classList.toggle('active', opt.textContent === state.uiState.editTag);
        });
    }

    function normalizeDisplayText(value) {
        return String(value ?? '')
            .replace(/[<>]/g, ch => ({ '<': '＜', '>': '＞' }[ch]))
            .trim();
    }

    function escapeHtml(value) {
        return String(value ?? '').replace(/[&<>"']/g, ch => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        }[ch]));
    }

    function normalizePlayerRecord(p) {
        if (!p) return p;
        p.name = normalizeDisplayText(p.name);
        p.familyTag = p.familyTag ? normalizeDisplayText(p.familyTag) : null;
        return p;
    }

    function makeUniquePlayerName(baseName, excludeId = null) {
        const base = normalizeDisplayText(baseName);
        const used = new Set(state.participants
            .filter(p => p.id !== excludeId)
            .map(p => p.name));
        if (!used.has(base)) return base;
        const suffixes = ['②','③','④','⑤','⑥','⑦','⑧','⑨','⑩'];
        for (const suffix of suffixes) {
            if (!used.has(base + suffix)) return base + suffix;
        }
        let n = 11;
        while (used.has(`${base}(${n})`)) n++;
        return `${base}(${n})`;
    }

    function addPlayer(type) {
        const nInput = document.getElementById('p-name');
        const name = normalizeDisplayText(nInput.value);
        if (!name) return alert('名前を入力してください');

        const dup = state.participants.find(p => p.name === name);
        const career = getCareerByName(name);

        if (dup) {
            // 同回に同名が既にいる → モーダル警告
            showDupModal({
                title: '⚠️ 同じ名前がいます',
                body: `「<b>${name}</b>」はすでに今回の参加者に登録されています。<br><br>別人として追加しますか？`,
                confirmLabel: '名前を区別して追加',
                cancelLabel: 'キャンセル',
                onConfirm: () => _doAddPlayer(makeUniquePlayerName(name), type)
            });
        } else if (career.matches > 0) {
            // 過去大会に同名 → 紐付き確認モーダル
            showDupModal({
                title: '✅ 過去の記録が見つかりました',
                body: `「<b>${name}</b>」は過去 <b>${career.count}</b> 大会の記録があります。<br>通算成績：<b>${career.wins}勝 / ${career.matches}戦</b><br><br>同一人物として登録しますか？`,
                confirmLabel: '同一人物として登録',
                cancelLabel: '別人として登録',
                onConfirm: () => _doAddPlayer(name, type),
                onCancel:  () => _doAddPlayer(makeUniquePlayerName(name), type) // 別人は名前を区別して追加
            });
        } else {
            _doAddPlayer(name, type);
        }
    }

    function _doAddPlayer(name, type) {
        const nInput = document.getElementById('p-name');
        name = normalizeDisplayText(name);
        // 通算成績は名前基準なので、どの登録経路でも同名を作らない。
        if (state.participants.some(p => p.name === name)) {
            return alert('同じ名前の参加者がいます。区別できる名前に変更してください。');
        }
        state.participants.push({
            id: 'p' + Date.now() + Math.random(),
            name, type,
            familyTag: state.uiState.regTag || state.settings.defaultFamilyTag || null,
            status: 'waiting',
            wins: 0, matches: 0, draws: 0,
            currentStreak: 0, maxStreak: 0,
            waitOrder: Date.now(), lastOpponentId: null,
        });
        nInput.value = ''; state.uiState.regTag = null;
        document.querySelectorAll('#reg-tag-selector .tag-opt').forEach(opt => opt.classList.remove('active'));
        save(); renderAll();
    }

    function showDupModal({ title, body, confirmLabel, cancelLabel, onConfirm, onCancel }) {
        const overlay = document.getElementById('dup-modal');
        document.getElementById('dup-modal-title').innerHTML = title;
        document.getElementById('dup-modal-body').innerHTML = body;
        const confirmBtn = document.getElementById('dup-modal-confirm');
        const cancelBtn  = document.getElementById('dup-modal-cancel');
        confirmBtn.textContent = confirmLabel;
        cancelBtn.textContent  = cancelLabel || 'キャンセル';
        confirmBtn.onclick = () => { overlay.style.display = 'none'; if (onConfirm) onConfirm(); };
        cancelBtn.onclick  = () => { overlay.style.display = 'none'; if (onCancel)  onCancel();  };
        overlay.style.display = 'flex';
    }

    function saveMatchingSettings() {
        const tm = document.getElementById('target-matches-input');
        state.settings.targetMatches = tm ? (parseInt(tm.value) || 0) : 0;
        // maxTables/tableNamesも同時保存（詳細設定側でも保存されるが整合性のため）
        const mt = document.getElementById('max-tables-input');
        const tn = document.getElementById('table-names-input');
        const ut = document.getElementById('use-tables-input');
        if (ut) state.settings.useTables = !!ut.checked;
        if (mt) state.settings.maxTables = parseInt(mt.value) || 0;
        if (tn) { const v = normalizeDisplayText(tn.value || ''); state.settings.tableNames = v ? v.split(',').map(s=>normalizeDisplayText(s)).filter(Boolean) : []; }
        save(); renderAll();
        const btn = document.querySelector('[onclick="saveMatchingSettings()"]');
        if (btn) { btn.textContent = '✅ 保存済み'; setTimeout(() => { btn.textContent = '保存'; }, 1500); }
    }
    function setFinalThresh(val) {
        state.settings.finalThresh = val;
        syncFinalThreshUI();
    }
    function syncFinalThreshUI() {
        const v = state.settings.finalThresh || 4;
        [['final-thresh-4', 4], ['final-thresh-7', 7], ['final-thresh-99', 99]].forEach(([id, n]) => {
            const el = document.getElementById(id);
            if (!el) return;
            const active = v === n;
            el.style.background  = active ? 'var(--primary)' : 'white';
            el.style.color       = active ? 'white' : '#888';
            el.style.borderColor = active ? 'var(--primary)' : '#ddd';
        });
    }





    // ── 大会ルール設定 ──────────────────────────────────────
    function setRematch(val) {
        state.settings.allowRematch = val;
        _setToggle2('rematch-off','rematch-on', !val, val);
        save();
    }
    function _setToggle2(id0, id1, active0, active1) {
        [[id0, active0],[id1, active1]].forEach(([id, active]) => {
            const el = document.getElementById(id);
            if (!el) return;
            el.style.background  = active ? 'var(--primary)' : 'white';
            el.style.color       = active ? 'white' : '#888';
            el.style.borderColor = active ? 'var(--primary)' : '#ddd';
        });
    }
    
    function setRankTarget(val) {
        state.settings.rankTarget = val;
        _syncRankTargetButtons(val);
        save(); renderRanking();
    }
    function _syncRankTargetButtons(val) {
        // 設定タブのボタン
        _setToggle2('rank-target-student','rank-target-all', val==='student', val==='all');
        // 結果タブのボタン
        _setToggle2('rtb-student','rtb-all', val==='student', val==='all');
        // 切り替えバーは今回タブのみ表示
        const bar = document.getElementById('rank-target-toggle-bar');
        if (bar) bar.style.display = (state.uiState.rankTab === 'current') ? 'flex' : 'none';
    }

    // 順位基準リストのレンダリング
    const RANK_CRITERIA_DEFS = [
        { key:'wins',   label:'🏅 勝利数',     desc:'勝った回数（必須・常にON）', required: true },
        { key:'streak', label:'🔥 最長連勝数',  desc:'大会中の最高連勝記録' },
        { key:'h2h',    label:'⚔️ 直接対決',   desc:'同率の2人が対戦した結果' },
        { key:'omw',    label:'📊 オポーネント勝率', desc:'自分が対戦した相手たちの平均勝率。強い相手と戦うほど有利' },
    ];
    function renderRankCriteriaUI() {
        const container = document.getElementById('rank-criteria-list');
        if (!container) return;
        const criteria = state.settings.rankCriteria || ['wins','streak','h2h','omw'];
        container.innerHTML = '';
        RANK_CRITERIA_DEFS.forEach((def, idx) => {
            const isOn = criteria.includes(def.key);
            const priority = criteria.indexOf(def.key) + 1;
            container.innerHTML += `
            <div style="display:flex;align-items:center;gap:10px;padding:10px 0;border-bottom:1px solid #eee;">
                <div style="min-width:24px;text-align:center;font-size:13px;color:#aaa;font-weight:bold;">${def.required ? '①' : (isOn ? priority+'.' : '-')}</div>
                <div style="flex:1;">
                    <div style="font-size:14px;font-weight:bold;">${def.label}</div>
                    <div style="font-size:11px;color:#aaa;">${def.desc}</div>
                </div>
                ${def.required
                    ? `<span style="font-size:12px;color:#aaa;padding:6px 10px;">必須</span>`
                    : `<button onclick="toggleRankCriteria('${def.key}')" style="padding:6px 14px;border-radius:8px;border:2px solid ${isOn?'var(--primary)':'#ddd'};background:${isOn?'var(--primary)':'white'};color:${isOn?'white':'#888'};font-size:13px;font-weight:bold;cursor:pointer;">${isOn?'ON':'OFF'}</button>`
                }
            </div>`;
        });
    }
    function toggleRankCriteria(key) {
        let c = [...(state.settings.rankCriteria || ['wins','streak','h2h','omw'])];
        if (c.includes(key)) {
            c = c.filter(x => x !== key);
        } else {
            c.push(key);
            // winsの後に挿入する自然な順序を維持
            const order = ['wins','streak','h2h','omw'];
            c.sort((a,b) => order.indexOf(a) - order.indexOf(b));
        }
        if (!c.includes('wins')) c.unshift('wins');
        state.settings.rankCriteria = c;
        save();
        renderRankCriteriaUI();
        renderRanking();
    }

    // 指定プレイヤーの直前の対戦相手IDを返す（履歴の末尾から自分が出てくる最初の試合）

    // 現在の連敗数を返す（historyの末尾から連続して負けている数）
    function _currentLossStreak(pid) {
        let streak = 0;
        const myHistory = state.history.filter(h => h.p1Id === pid || h.p2Id === pid);
        for (let i = myHistory.length - 1; i >= 0; i--) {
            const h = myHistory[i];
            if (h.isDraw) break;
            if (h.winnerId === pid) break; // 勝ちがあれば終了
            streak++;
        }
        return streak;
    }

    // ── 詳細マッチング設定（上級） ────────────────────────────
    function toggleAdvancedMatching() {
        const body = document.getElementById('advanced-matching-body');
        const btn  = document.getElementById('btn-toggle-advanced');
        if (!body || !btn) return;
        const open = body.style.display === 'none';
        body.style.display = open ? 'block' : 'none';
        btn.textContent = open ? '▲ 閉じる' : '▼ 展開';
        if (open) syncAdvancedSettingsUI();
    }

    const ADULT_PENALTY_PRESETS = {
        off:  { value: 0,      label: '区別なし。勝利数差だけを優先します。' },
        low:  { value: 80000,  label: '弱め。必要なら大人と子供も自然に組みます。' },
        mid:  { value: 200000, label: '標準。子供同士・大人同士をほどよく優先します。' },
        high: { value: 600000, label: '強め。大人と子供の組み合わせをかなり後回しにします。' }
    };

    function setAdultPenaltyPreset(key) {
        const preset = ADULT_PENALTY_PRESETS[key] || ADULT_PENALTY_PRESETS.mid;
        state.settings.mixedTypePenalty = preset.value;
        save();
        syncAdvancedSettingsUI();
        refreshProposals();
    }

    function _currentAdultPenaltyPreset() {
        const v = state.settings.mixedTypePenalty;
        if (v === 0) return 'off';
        if (v <= 80000) return 'low';
        if (v >= 600000) return 'high';
        return 'mid';
    }

    function _syncAdultPenaltyButtons() {
        const current = _currentAdultPenaltyPreset();
        [['ap-low','low'], ['ap-mid','mid'], ['ap-high','high'], ['ap-off','off']].forEach(([id, key]) => {
            const el = document.getElementById(id);
            if (!el) return;
            const active = current === key;
            el.style.background = active ? 'var(--primary)' : 'white';
            el.style.color = active ? 'white' : '#888';
            el.style.borderColor = active ? 'var(--primary)' : '#ddd';
        });
        const desc = document.getElementById('ap-desc');
        if (desc) desc.textContent = ADULT_PENALTY_PRESETS[current].label;
    }

    function syncAdvancedSettingsUI() {
        _syncAdultPenaltyButtons();
        const utEl = document.getElementById('use-tables-input');
        if (utEl) utEl.checked = !!state.settings.useTables;
        const mtEl = document.getElementById('max-tables-input');
        if (mtEl) mtEl.value = state.settings.maxTables || 0;
        const tnEl = document.getElementById('table-names-input');
        if (tnEl) tnEl.value = (state.settings.tableNames || []).join(',');
        [mtEl, tnEl].forEach(el => {
            if (!el) return;
            el.disabled = !state.settings.useTables;
            el.style.opacity = state.settings.useTables ? '1' : '0.45';
        });
    }

    function syncTableGuidanceInput() {
        const ut = document.getElementById('use-tables-input');
        if (!ut) return;
        state.settings.useTables = !!ut.checked;
        save();
        syncAdvancedSettingsUI();
        refreshProposals();
    }



    function saveAdvancedSettings() {
        const mt = document.getElementById('max-tables-input');
        const tn = document.getElementById('table-names-input');
        const ut = document.getElementById('use-tables-input');
        if (ut) state.settings.useTables = !!ut.checked;
        if (mt) state.settings.maxTables = parseInt(mt.value) || 0;
        if (tn) { const v = normalizeDisplayText(tn.value || ''); state.settings.tableNames = v ? v.split(',').map(s=>normalizeDisplayText(s)).filter(Boolean) : []; }
        save();
        syncAdvancedSettingsUI();
        refreshProposals();
        const btn = document.querySelector('[onclick="saveAdvancedSettings()"]');
        if (btn) { btn.textContent = '✅ 保存済み'; setTimeout(() => btn.textContent = '🔧 詳細設定を保存', 1500); }
    }

    function resetAdvancedSettings() {
        if (!confirm('詳細マッチング設定をデフォルト値に戻しますか？')) return;
        const s = state.settings;
        s.winDiffWeight = 800000; s.mixedTypePenalty = 200000;
        s.useTables = false;
        s.maxTables = 0;
        s.tableNames = [];
        save();
        syncAdvancedSettingsUI();
        alert('デフォルト値に戻しました');
    }

    
    function refreshProposals() {
        // ペア案と待機/対戦中リストだけ更新。スクロール位置を変えない。
        renderCountdownAndFinal();
        renderHome();
        const area = document.getElementById('proposal-area');
        const batchBtn = document.getElementById('btn-batch-start');
        const sets = solvePairings();
        if (area) area.innerHTML = '';
        if (batchBtn) batchBtn.style.display = sets.length > 1 ? 'block' : 'none';
        if (!area) return;
        if (state.participants.length === 0) {
            area.innerHTML = `<div style="text-align:center;color:#aaa;padding:40px 20px;">
                <div style="font-size:40px;margin-bottom:12px;">👥</div>
                <div style="font-size:16px;font-weight:bold;margin-bottom:8px;">参加者がいません</div>
                <button class="btn btn-primary" style="width:auto;padding:12px 24px;font-size:16px;" onclick="showView('view-settings')">⚙️ 設定へ</button>
            </div>`;
            _renderWaitingResting();
            return;
        }
        area.innerHTML = renderMatchingDiagnostics(sets);
        if (sets.length > 0) {
            const group = document.createElement('div');
            group.className = 'proposal-group';
            group.innerHTML = `<div style="color:white;text-align:center;font-weight:bold;margin-bottom:15px;">⚡ 推奨ペア案 (${sets.length}試合分)</div>`;
            sets.forEach((s, i) => {
                const h2h = s.h2hCount !== undefined ? s.h2hCount : headToHeadCount(s.p1.id, s.p2.id);
                const h2hLabel = h2h > 0 ? `<span style="font-size:11px;color:${h2h >= 3 ? '#e63946' : '#aaa'};margin-left:6px;">（${h2h + 1}戦目）</span>` : '';
                // 連勝×連敗アラート
                const cs1=s.p1.currentStreak||0, cs2=s.p2.currentStreak||0;
                const losses1=_currentLossStreak(s.p1.id), losses2=_currentLossStreak(s.p2.id);
                const streakAlert=((cs1>=2&&losses2>=2)||(cs2>=2&&losses1>=2))
                    ? `<br><span style="font-size:11px;font-weight:bold;padding:2px 7px;border-radius:4px;display:inline-block;color:white;margin-top:4px;background:#c0392b;">⚠️ 連勝×連敗の組合せ</span>` : '';
                const tableIndex = Number.isInteger(s.tableIndex) ? s.tableIndex : i;
                const tableLabelText = getTableLabel(tableIndex);
                const tableBadge = usesTableGuidance()
                    ? `<span class="table-badge" title="${getTableTitle(tableIndex)}">${tableLabelText}</span>`
                    : '';
                const tableArg = usesTableGuidance() ? tableIndex : 'null';
                group.innerHTML += `<div class="match-card">
                    <div class="match-info">
                        ${tableBadge}
                        <b>${s.p1.name}(${totalWins(s.p1)})</b>
                        <span class="vs-label">VS</span>
                        <b>${s.p2.name}(${totalWins(s.p2)})</b>${h2hLabel}
                        ${s.h2hCount > 0 ? `<br><span class="avoid-label" style="background:#888;">🔁 再戦（${s.h2hCount+1}戦目）</span>` : s.isRecent ? '<br><span class="avoid-label">直前回避中</span>' : ''}
                        ${streakAlert}
                    </div>
                    <button class="btn btn-primary" style="width:90px;margin:0;padding:10px;font-size:16px;"
                        onclick="startSingleMatch('${s.p1.id}','${s.p2.id}',${s.isRecent},${tableArg})">案内</button>
                </div>`;
            });
            area.appendChild(group);
        }
        _renderWaitingResting();
    }

    // 待機・休憩リストだけ更新
    function _renderWaitingResting() {
        syncManualSelectionUI();
        const wList = document.getElementById('waiting-list');
        if (wList) {
            wList.innerHTML = '';
            state.participants.filter(p => p.status === 'waiting')
                .sort((a,b)=>(a.waitOrder-b.waitOrder))
                .forEach(p => {
                    const isSel = state.uiState.selectedIds.includes(p.id);
                    const cs=p.currentStreak||0, cl=_currentLossStreak(p.id);
                    const streakBadge=cs>=2?`<span style="font-size:11px;background:#e63946;color:white;border-radius:4px;padding:1px 6px;margin-left:4px;">🔥${cs}連勝</span>`:cl>=2?`<span style="font-size:11px;background:#6c757d;color:white;border-radius:4px;padding:1px 6px;margin-left:4px;">💧${cl}連敗</span>`:'';
                    wList.innerHTML += `<div class="p-item ${p.type==='adult'?'is-adult':''} ${isSel?'selected':''}">
                        <div>${p.type==='adult'?'👤':'🎒'} <b>${p.name}</b>${streakBadge} ${p.familyTag?'<span style="color:#bbb;font-size:12px;">('+p.familyTag+')</span>':''}<br>
                        <small>${totalWins(p)}勝/${totalMatches(p)}戦</small></div>
                        <div style="display:flex;gap:10px;">
                            <button class="status-btn" onclick="togglePlayerStatus('${p.id}','resting')">休</button>
                            <button class="status-btn" style="background:${isSel?'var(--warning)':'#f8f9fa'};width:60px;" onclick="toggleSelect('${p.id}')">${isSel?'解除':'選'}</button>
                        </div>
                    </div>`;
                });
        }
        const rList = document.getElementById('resting-list');
        if (rList) {
            rList.innerHTML = '';
            state.participants.filter(p=>p.status==='resting').forEach(p => {
                rList.innerHTML += `<div class="p-item" style="color:#999">
                    <div>${p.name}</div>
                    <button class="status-btn" onclick="togglePlayerStatus('${p.id}','waiting')">復帰</button>
                </div>`;
            });
        }
    }
    
    function setCopyFormat(fmt) {
        state.settings.copyFormat = fmt;
        save();
        syncCopyFormatUI();
    }
    function syncCopyFormatUI() {
        const fmt = state.settings.copyFormat || 'simple';
        [['copy-fmt-simple','simple'],['copy-fmt-detailed','detailed']].forEach(([id, f]) => {
            const el = document.getElementById(id);
            if (!el) return;
            const active = fmt === f;
            el.style.background  = active ? 'var(--primary)' : 'white';
            el.style.color       = active ? 'white' : '#888';
            el.style.borderColor = active ? 'var(--primary)' : '#ddd';
        });
        const prev = document.getElementById('copy-fmt-preview');
        if (prev) {
            const students = [...state.participants].filter(p => p.type === 'student')
                .sort((a,b) => totalWins(b)-totalWins(a)).slice(0,3);
            prev.textContent = students.length
                ? buildRankText(fmt, students)
                : '（参加者を登録するとプレビューが表示されます）';
        }
    }

    function savePostTitle() {
        const inp = document.getElementById('post-title-input');
        if (inp) {
            state.settings.postTitle = normalizeDisplayText(inp.value);
            inp.value = state.settings.postTitle;
        }
        save();
    }

    function saveAwardMeta() {
        const eventInput = document.getElementById('award-event-input');
        const organizerInput = document.getElementById('award-organizer-input');
        if (eventInput) {
            state.settings.awardEventName = normalizeDisplayText(eventInput.value).trim();
            eventInput.value = state.settings.awardEventName;
        }
        if (organizerInput) {
            state.settings.awardOrganizerName = normalizeDisplayText(organizerInput.value).trim();
            organizerInput.value = state.settings.awardOrganizerName;
        }
        save();
    }

    function buildRankText(fmt, players) {
        const criteria = state.settings.rankCriteria || ['wins','streak','h2h','omw'];
        const rankTarget = state.settings.rankTarget || 'student';
        const list = players || [...state.participants]
            .filter(p => rankTarget === 'all' || p.type === 'student')
            .sort((a, b) => {
                if (rankTarget === 'student' && a.type !== b.type) return a.type === 'adult' ? 1 : -1;
                for (const c of criteria) {
                    if (c === 'wins')   { const d = totalWins(b)-totalWins(a);         if (d) return d; }
                    if (c === 'streak') { const d = totalMaxStreak(b)-totalMaxStreak(a); if (d) return d; }
                    if (c === 'h2h')    { const d = getHeadToHead(a.id, b.id);          if (d) return -d; }
                    if (c === 'omw')    { const d = compareOppoMetrics(a, b);           if (d) return d; }
                }
                return 0;
            });
        const titleInput = document.getElementById('post-title-input');
        const title = (titleInput && normalizeDisplayText(titleInput.value)) || state.settings.postTitle || 'ガンスリンガー順位結果発表';
        const date = new Date().toLocaleDateString('ja-JP');
        let t = `【${title}】\n${date}\n`;
        list.forEach((p, i) => {
            const losses = Math.max(0, totalMatches(p) - totalWins(p));
            const maxStreak = totalMaxStreak(p);
            const omw = Math.round(calcOMW(p) * 100);
            if (fmt === 'simple') {
                t += `${i+1}位 ${p.name} ${totalWins(p)}勝${losses}敗\n`;
            } else {
                t += `${i+1}位 ${p.name} ${totalWins(p)}勝${losses}敗（最大${maxStreak}連勝） オポ${omw}%\n`;
            }
        });
        const publicUrl = normalizeDisplayText(state.settings.publicResultUrl || '').trim();
        if (publicUrl) t += `\n詳細結果はこちら\n${publicUrl}\n`;
        return t;
    }

    function savePublicResultUrl() {
        const input = document.getElementById('public-result-url-input');
        if (!input) return;
        state.settings.publicResultUrl = normalizeDisplayText(input.value).trim();
        input.value = state.settings.publicResultUrl;
        save();
        renderNetlifyPublishPanel();
    }

    function saveDisplaySettings() {
        const sel = document.getElementById('default-tag-input');
        if (sel) state.settings.defaultFamilyTag = sel.value || null;
        save();
        const btn = document.querySelector('[onclick="saveDisplaySettings()"]');
        if (btn) { btn.textContent = '✅ 保存済み'; setTimeout(() => { btn.textContent = '保存'; }, 1500); }
    }

    function syncSettingsUI() {
        const tm = document.getElementById('target-matches-input');
        if (tm) tm.value = state.settings.targetMatches || 0;

        syncCopyFormatUI();
        syncFinalThreshUI();
        syncAdvancedSettingsUI();
        // 大会ルール設定UI
        _setToggle2('rank-target-student','rank-target-all',
            (state.settings.rankTarget||'student')==='student',
            (state.settings.rankTarget||'student')==='all');
        _syncRankTargetButtons(state.settings.rankTarget || 'student');
        renderRankCriteriaUI();
        _setToggle2('rematch-off','rematch-on', !state.settings.allowRematch, !!state.settings.allowRematch);
        // 詳細設定: 卓（syncAdvancedSettings内でも更新されるがここでも初期化）
        const utEl = document.getElementById('use-tables-input');
        if (utEl) utEl.checked = !!state.settings.useTables;
        const mtEl = document.getElementById('max-tables-input');
        if (mtEl) mtEl.value = state.settings.maxTables || 0;
        const tnEl = document.getElementById('table-names-input');
        if (tnEl) tnEl.value = (state.settings.tableNames || []).join(',');

        const postTitle = document.getElementById('post-title-input');
        if (postTitle && !postTitle.value) postTitle.value = state.settings.postTitle || '';
        const awardEvent = document.getElementById('award-event-input');
        if (awardEvent) awardEvent.value = state.settings.awardEventName || '';
        const awardOrganizer = document.getElementById('award-organizer-input');
        if (awardOrganizer) awardOrganizer.value = state.settings.awardOrganizerName || '';
        const publicUrl = document.getElementById('public-result-url-input');
        if (publicUrl && document.activeElement !== publicUrl) publicUrl.value = state.settings.publicResultUrl || '';
        renderNetlifyPublishPanel();

        // デフォルトタグセレクト（動的タグに合わせて再構築）
        const sel = document.getElementById('default-tag-input');
        if (sel) {
            sel.innerHTML = '';
            // 「なし」選択肢を先頭に追加
            const noneOpt = document.createElement('option');
            noneOpt.value = ''; noneOpt.textContent = 'なし（タグなし）';
            sel.appendChild(noneOpt);
            getAvailableTags().forEach(tag => {
                const o = document.createElement('option');
                o.value = o.textContent = tag;
                sel.appendChild(o);
            });
            sel.value = state.settings.defaultFamilyTag || '';
        }

        const ti = document.getElementById('settings-tournament-info');
        if (ti) {
            const eName = state.settings.eventName ? `「${state.settings.eventName}」` : '';
            ti.innerHTML = `<div style="display:flex;gap:16px;flex-wrap:wrap;">
                <span style="font-size:14px;color:#888;">${eName} 参加者 <b style="color:var(--dark);">${state.participants.length}</b>人</span>
                <span style="font-size:14px;color:#888;">試合数 <b style="color:var(--dark);">${state.history.length}</b>戦</span>
            </div>`;
        }
        // 大会名入力欄を同期
        const enInput = document.getElementById('event-name-input');
        if (enInput && !enInput.value) enInput.value = state.settings.eventName || '';
        const pl = document.getElementById('settings-player-list');
        if (pl) {
            if (state.participants.length === 0) {
                pl.innerHTML = '<div style="text-align:center;color:#aaa;font-size:14px;padding:10px 0;">参加者がいません</div>';
            } else {
                pl.innerHTML = state.participants.map(p => {
                    const statusBadge = p.status === 'playing'
                        ? `<span style="font-size:11px;background:#e63946;color:white;border-radius:4px;padding:1px 6px;margin-left:4px;">⚔️対戦中</span>`
                        : p.status === 'resting'
                            ? `<span style="font-size:11px;background:#aaa;color:white;border-radius:4px;padding:1px 6px;margin-left:4px;">💤休憩</span>`
                            : `<span style="font-size:11px;background:#28a745;color:white;border-radius:4px;padding:1px 6px;margin-left:4px;">🟢待機</span>`;
                    return `<div style="display:flex;justify-content:space-between;align-items:center;padding:8px 0;border-bottom:1px solid #eee;font-size:15px;">
                        <span>${p.type==='adult'?'👤':'🎒'} <b>${p.name}</b>${statusBadge} <span style="color:#bbb;font-size:12px;">${p.familyTag ? '(' + p.familyTag + ')' : ''}</span></span>
                        <button class="status-btn" onclick="openEdit('${p.id}')">修正</button>
                    </div>`;
                }).join('');
            }
        }
    }

    function renderFirstGuide() {
        const area = document.getElementById('first-guide-area');
        if (!area) return;
        if (state.participants.length > 0) { area.innerHTML = ''; return; }
        area.innerHTML = `
        <!-- ガンスリンガーとは -->
        <div style="background:linear-gradient(135deg,#1e2230,#2c3e50);color:white;border-radius:18px;padding:20px 22px;margin-bottom:12px;border:2px solid var(--final-gold);">
            <div style="font-size:17px;font-weight:900;color:var(--final-gold);margin-bottom:14px;">⚔️ ガンスリンガーとは？</div>
            <div style="font-size:13px;color:#ddd;line-height:2;">
                <b style="color:white;font-size:15px;">🎯 基本ルール</b><br>
                ・参加者全員が <b style="color:var(--final-gold);">待機列</b> に並び、順番に対戦します<br>
                ・対戦ペアは <b style="color:var(--primary);">アプリが自動で決定</b>（勝利数が近い人同士を優先）<br>
                ・1試合終わった人は待機列の最後尾に戻ります<br>
                ・試合中の人は対戦が終わるまで待機列に入りません<br>
                <br>
                <b style="color:white;font-size:15px;">🏆 順位のつけ方</b><br>
                ・初期設定では <b style="color:var(--final-gold);">子供（🎒）だけが順位の対象</b>です<br>
                ・大人（👤）はストッパー役として参加し、順位には入りません<br>
                ・大人だけの大会や、大人も順位対象にしたい場合は <b style="color:white;">設定タブの「順位をつける対象」</b> で切り替えできます<br>
                ・順位は <b style="color:white;">① 勝利数 → ② 最長連勝 → ③ 直接対決 → ④ OPP勝率</b> の順で決定<br>
                <br>
                <b style="color:white;font-size:15px;">👤 大人の参加について</b><br>
                ・大人も子供も<b style="color:var(--final-gold);">勝利数が近い人同士</b>でマッチングします<br>
                ・同じ勝利数なら子供同士・大人同士が優先されます<br>
                ・詳細マッチング調整で、大人と子供をどれだけ分けるかも変更できます<br>
                ・必要に応じて卓番号を使い、何番卓で対戦するかも案内できます<br>
                ・勝ちが増えれば自然と強い相手と当たるようになります
            </div>
        </div>
        <!-- 使い方ステップ -->
        <div style="background:white;border-radius:18px;padding:20px 22px;margin-bottom:12px;border:2px solid var(--primary);box-shadow:0 2px 12px rgba(79,142,247,0.15);">
            <div style="font-size:15px;font-weight:900;color:var(--primary);margin-bottom:14px;">👋 はじめの手順</div>
            <div style="display:flex;flex-direction:column;gap:10px;">
                <div style="display:flex;align-items:flex-start;gap:12px;">
                    <span style="background:var(--primary);color:white;border-radius:50%;width:28px;height:28px;display:flex;align-items:center;justify-content:center;font-weight:900;font-size:14px;flex-shrink:0;">1</span>
                    <div style="font-size:14px;color:#333;line-height:1.6;"><b>⚙️ 設定タブ</b> を開き、参加者を登録<br><span style="color:#888;font-size:12px;">🎒子供 or 👤大人 を選んで登録。同じ家族は同じタグ（A・B…）を設定します。卓番号で案内したい場合は詳細マッチング調整からONにできます</span></div>
                </div>
                <div style="display:flex;align-items:flex-start;gap:12px;">
                    <span style="background:var(--primary);color:white;border-radius:50%;width:28px;height:28px;display:flex;align-items:center;justify-content:center;font-weight:900;font-size:14px;flex-shrink:0;">2</span>
                    <div style="font-size:14px;color:#333;line-height:1.6;"><b>⚔️ 案内タブ</b> で「♻️ 更新」を押すと対戦ペアが表示<br><span style="color:#888;font-size:12px;">「案内」を押すと試合開始になり、次の案内候補へ進めます。2人以上が待機していれば自動提案されます</span></div>
                </div>
                <div style="display:flex;align-items:flex-start;gap:12px;">
                    <span style="background:var(--primary);color:white;border-radius:50%;width:28px;height:28px;display:flex;align-items:center;justify-content:center;font-weight:900;font-size:14px;flex-shrink:0;">3</span>
                    <div style="font-size:14px;color:#333;line-height:1.6;"><b>📝 結果入力タブ</b> で勝敗を入力<br><span style="color:#888;font-size:12px;">対戦が終わったら勝ち・負け・引分を選んで確定。自動で待機列に戻ります</span></div>
                </div>
                <div style="display:flex;align-items:flex-start;gap:12px;">
                    <span style="background:var(--success);color:white;border-radius:50%;width:28px;height:28px;display:flex;align-items:center;justify-content:center;font-weight:900;font-size:14px;flex-shrink:0;">🏁</span>
                    <div style="font-size:14px;color:#333;line-height:1.6;"><b>🏆 結果・順位タブ</b> でリアルタイム順位を確認<br><span style="color:#888;font-size:12px;">順位対象は設定で変更できます。「📋 順位コピー」でテキスト共有も可能</span></div>
                </div>
            </div>
            <button class="btn btn-primary" style="margin-top:16px;font-size:16px;padding:14px;" onclick="showView('view-settings')">⚙️ 参加者を登録する</button>
        </div>`;
    }

    function saveEventName() {
        const inp = document.getElementById('event-name-input');
        if (inp) {
            state.settings.eventName = normalizeDisplayText(inp.value);
            inp.value = state.settings.eventName;
        }
        save();
        const btn = document.querySelector('[onclick="saveEventName()"]');
        if (btn) { btn.textContent = '✅ 保存済み'; setTimeout(() => { btn.textContent = '保存'; }, 1500); }
        renderAll();
    }

    function renderHome() {
        renderFirstGuide();
        const badge = document.getElementById('home-tournament-badge');
        if (badge) {
            badge.textContent = '⚔️ ガンスリンガー';
        }

        const stats = document.getElementById('home-stats');
        if (stats) {
            const students = state.participants.filter(p => p.type === 'student');
            const adults   = state.participants.filter(p => p.type === 'adult');
            const waiting  = state.participants.filter(p => p.status === 'waiting').length;
            const playing  = state.participants.filter(p => p.status === 'playing').length;
            const resting  = state.participants.filter(p => p.status === 'resting').length;
            if (state.participants.length === 0) {
                stats.innerHTML = '';
                stats.style.display = 'none';
                return;
            }
            stats.style.display = '';
            stats.innerHTML = `
                <!-- 待機/対戦/休憩を大きく -->
                <div style="display:flex;gap:8px;justify-content:center;margin-bottom:8px;">
                    <div style="flex:1;text-align:center;background:#e8f5e9;border-radius:10px;padding:10px 6px;">
                        <div style="font-size:28px;font-weight:900;color:#2e7d32;">${waiting}</div>
                        <div style="font-size:12px;color:#2e7d32;font-weight:bold;">🟢 待機</div>
                    </div>
                    <div style="flex:1;text-align:center;background:#ffebee;border-radius:10px;padding:10px 6px;">
                        <div style="font-size:28px;font-weight:900;color:var(--danger);">${playing}</div>
                        <div style="font-size:12px;color:var(--danger);font-weight:bold;">⚔️ 対戦中</div>
                    </div>
                    <div style="flex:1;text-align:center;background:#f5f5f5;border-radius:10px;padding:10px 6px;">
                        <div style="font-size:28px;font-weight:900;color:#888;">${resting}</div>
                        <div style="font-size:12px;color:#888;font-weight:bold;">💤 休憩</div>
                    </div>
                </div>
                <!-- 参加者数・試合数は小さく -->
                <div style="display:flex;gap:12px;justify-content:center;font-size:12px;color:#aaa;">
                    <span>子${students.length}人 / 大${adults.length}人</span>
                    <span>計${state.history.length}戦</span>
                </div>
                ${state.matches.length > 0 ? `<div style="margin-top:8px;border-top:1px dashed #eee;padding-top:8px;">
                    ${state.matches.map(m => {
                        const mp1 = state.participants.find(x=>x.id===m.p1Id);
                        const mp2 = state.participants.find(x=>x.id===m.p2Id);
                        if(!mp1||!mp2) return '';
                        const tableLabel = Number.isInteger(m.tableIndex) ? `${getTableLabel(getMatchTableIndex(m))} ` : '';
                        return `<div style="font-size:13px;color:#555;padding:2px 0;">${tableLabel}⚔️ <b>${mp1.name}</b>(${totalWins(mp1)}勝) vs <b>${mp2.name}</b>(${totalWins(mp2)}勝)${m.isFinal?'<span style="color:var(--final-gold);font-size:11px;margin-left:4px;">🏆最強決定戦</span>':''}</div>`;
                    }).join('')}
                </div>` : ''}`;
        }

        const recentLog = document.getElementById('home-recent-log');
        if (recentLog) {
            const recent = state.history.slice(-5).reverse();
            if (recent.length === 0) {
                recentLog.innerHTML = '<div style="padding:20px;text-align:center;color:#aaa;">まだ対戦がありません</div>';
            } else {
                recentLog.innerHTML = recent.map(h => {
                    const p1 = state.participants.find(x => x.id === h.p1Id);
                    const p2 = state.participants.find(x => x.id === h.p2Id);
                    if (!p1 || !p2) return '';
                    const t = new Date(h.endedAt).toLocaleTimeString([], { hour:'2-digit', minute:'2-digit' });
                    const winner = h.isDraw ? null : state.participants.find(x => x.id === h.winnerId);
                    const label = h.isDraw
                        ? `${p1.name} vs ${p2.name}`
                        : `<b>${winner?.name}</b> 勝 vs ${winner?.id === p1.id ? p2.name : p1.name}`;
                    const tableText = getTableHistoryPrefix(h);
                    return `<div class="p-item" style="font-size:14px;"><span style="color:#aaa;">[${t}]</span>&nbsp;${tableText}${label}</div>`;
                }).join('');
            }
        }
    }

    // [v88] 勝率重視 - ベイズ補正勝率（試合数が少なくても公平に）
    // 補正式: (wins + α) / (matches + α + β)  α=1, β=1 (事前分布: 50%勝率想定)
    function bayesWinRate(p) {
        const w = totalWins(p), m = totalMatches(p);
        return (w + 1) / (m + 2); // α=β=1
    }
    function totalWins(p)    { return (p.wins || 0); }
    function totalDraws(p)   { return (p.draws || 0); }
    function totalMatches(p) { return (p.matches || 0); }
    function totalMaxStreak(p) { return p.maxStreak || 0; }
    function totalPoints(p)  { return totalWins(p) * 3; } // 引き分け=両者負けのため加算なし

    // ── OMW% (Opponent Match Win %) ─────────────────────────
    // 対戦した全相手それぞれの補正後勝率を出し、その平均。下限33%。
    function oppWinRate(p) {
        const m = totalMatches(p);
        if (m === 0) return 1/3;
        const rate = totalWins(p) / m;
        return Math.max(rate, 1/3);
    }

    // 対戦相手のIDリストを返す（重複あり・不戦勝/opponentIdなし除外）
    function getOpponentIds(pid, opts = {}) {
        return state.history
            .filter(h => {
                if (!(h.p1Id === pid || h.p2Id === pid)) return false;
                const opponentId = h.p1Id === pid ? h.p2Id : h.p1Id;
                if (!opponentId) return false;
                if (opts.winsOnly && (h.isDraw || h.winnerId !== pid)) return false;
                return true;
            })
            .map(h => h.p1Id === pid ? h.p2Id : h.p1Id);
    }

    function _average(values, fallback = 0) {
        return values.length ? values.reduce((a, b) => a + b, 0) / values.length : fallback;
    }

    // ① OMW%: 対戦相手の補正後勝率平均（同じ相手は対戦回数分カウント）
    function calcOMW(p) {
        const oppIds = getOpponentIds(p.id);
        return _average(oppIds.map(id => {
            const opp = state.participants.find(x => x.id === id);
            return opp ? oppWinRate(opp) : 1/3;
        }), 1/3);
    }

    // ② 勝手累点: 自分が勝った相手の勝利数合計（同じ相手は勝利回数分カウント）
    function calcOppCumPoints(p) {
        const oppIds = getOpponentIds(p.id, { winsOnly: true });
        return oppIds.reduce((acc, id) => {
            const opp = state.participants.find(x => x.id === id);
            return acc + (opp ? totalWins(opp) : 0);
        }, 0);
    }

    // ③ 平均OMW%: 対戦相手たちのOMW%平均（同じ相手は対戦回数分カウント）
    function calcAverageOMW(p) {
        const oppIds = getOpponentIds(p.id);
        return _average(oppIds.map(id => {
            const opp = state.participants.find(x => x.id === id);
            return opp ? calcOMW(opp) : 1/3;
        }), 1/3);
    }

    function getOppoBreakdown(p) {
        const winOppIds = getOpponentIds(p.id, { winsOnly: true });
        const rows = [];
        state.history.forEach(h => {
            if (!(h.p1Id === p.id || h.p2Id === p.id)) return;
            const id = h.p1Id === p.id ? h.p2Id : h.p1Id;
            if (!id) return;
            const opp = state.participants.find(x => x.id === id);
            rows.push({
                id,
                name: opp ? opp.name : '（不明）',
                resultMark: h.isDraw ? '△' : (h.winnerId === p.id ? '⭕' : '❌'),
                wins: opp ? totalWins(opp) : 0,
                matches: opp ? totalMatches(opp) : 0,
                losses: opp ? Math.max(0, totalMatches(opp) - totalWins(opp) - totalDraws(opp)) : 0,
                winRate: opp ? oppWinRate(opp) : 1/3,
                omw: opp ? calcOMW(opp) : 1/3
            });
        });
        return {
            omw: calcOMW(p),
            defeatedOppWinCount: calcOppCumPoints(p),
            averageOmw: calcAverageOMW(p),
            opponents: rows,
            defeatedOpponents: winOppIds.map(id => {
                const opp = state.participants.find(x => x.id === id);
                return {
                    id,
                    name: opp ? opp.name : '（不明）',
                    wins: opp ? totalWins(opp) : 0
                };
            })
        };
    }

    function compareOppoMetrics(a, b) {
        let d = calcOMW(b) - calcOMW(a);
        if (d) return d;
        d = calcOppCumPoints(b) - calcOppCumPoints(a);
        if (d) return d;
        return calcAverageOMW(b) - calcAverageOMW(a);
    }

    // [v88] 状況バナー + 決勝提案
    function renderCountdownAndFinal() {
        const cdArea = document.getElementById('countdown-area');
        const finArea = document.getElementById('final-suggest-area');
        if (!cdArea || !finArea) return;

        // 上位状況バナー（シンプル版: 勝利数トップの名前だけ表示）
        const students = state.participants.filter(p => p.type === 'student' && totalMatches(p) > 0);
        if (students.length >= 2) {
            students.sort((a,b) => totalWins(b) - totalWins(a));
            const top = students[0];
            const second = students[1];
            const diff = totalWins(top) - totalWins(second);
            if (diff >= 2) {
                cdArea.innerHTML = `<div style="background:linear-gradient(135deg,#1e2230,#2c3e50);color:white;border-radius:16px;padding:14px 18px;margin-bottom:14px;border:2px solid #e63946;text-align:center;">
                    <div style="font-size:13px;color:#e63946;font-weight:bold;letter-spacing:1px;margin-bottom:6px;">👑 単独トップ</div>
                    <div style="font-size:16px;font-weight:bold;">${top.name}（${totalWins(top)}勝）が${diff}勝リード中</div>
                </div>`;
            } else if (diff === 0) {
                const tied = students.filter(p => totalWins(p) === totalWins(top));
                if (tied.length >= 2) {
                    cdArea.innerHTML = `<div style="background:linear-gradient(135deg,#1e2230,#2c3e50);color:white;border-radius:16px;padding:14px 18px;margin-bottom:14px;border:2px solid #f5a623;text-align:center;">
                        <div style="font-size:13px;color:#f5a623;font-weight:bold;letter-spacing:1px;margin-bottom:6px;">🎯 同率首位</div>
                        <div style="font-size:15px;font-weight:bold;">${tied.map(p=>p.name+'('+totalWins(p)+'勝)').join('・')}</div>
                    </div>`;
                } else { cdArea.innerHTML = ''; }
            } else { cdArea.innerHTML = ''; }
        } else { cdArea.innerHTML = ''; }


        const top1 = students[0], top2 = students[1];
        finArea.innerHTML = '';
        if (!top1 || !top2) return;

        const r1 = Math.round(bayesWinRate(top1) * 100);
        const r2 = Math.round(bayesWinRate(top2) * 100);
        const rateDiff = r1 - r2;
        const alreadyFinal = state.matches.some(m => m.isFinal);
        const bothFree = top1.status !== 'playing' && top2.status !== 'playing';
        const bothWaiting = top1.status === 'waiting' && top2.status === 'waiting';
        const restingNames = [top1,top2].filter(p=>p.status==='resting').map(p=>p.name);
        const restingMsg = restingNames.length ? `（${restingNames.join('・')} が休憩中です）` : '';

        const finalThresh = state.settings.finalThresh || 4;
        if (finalThresh >= 99) { finArea.innerHTML = ''; return; }
        if (!alreadyFinal && bothFree && rateDiff <= 10 && totalMatches(top1) >= finalThresh && totalMatches(top2) >= finalThresh) {
            finArea.innerHTML = `<div class="card" style="background:linear-gradient(135deg,#fff8e1,#fffbe6);border:2px solid var(--final-gold);text-align:center;padding:18px;">
                <div class="final-badge" style="font-size:14px;">🏆 最強決定戦を提案</div>
                <div style="margin:10px 0; font-size:20px; font-weight:900;">
                    ${top1.name}(${r1}%) <span style="color:var(--danger)">VS</span> ${top2.name}(${r2}%)
                </div>
                <div style="font-size:13px; color:#888; margin-bottom:12px;">補正勝率差 ${rateDiff}% — 今が決める時！</div>
                ${bothWaiting
                    ? `<button class="btn" style="background:var(--final-gold);color:#333;font-size:18px;padding:14px;" onclick="startFinalMatch('${top1.id}','${top2.id}')">⚡ 最強決定戦スタート</button>`
                    : `<div style="color:#e67e22;font-size:14px;font-weight:bold;">${restingMsg || '（どちらかが対戦中です）'}</div>`}
            </div>`;
        }
    }

    function startFinalMatch(id1, id2) {
        const p1 = state.participants.find(p => p.id === id1);
        const p2 = state.participants.find(p => p.id === id2);
        if (!p1 || !p2) return;
        if (p1.familyTag && p1.familyTag === p2.familyTag && !confirm('家族同士ですが開始しますか？')) return;
        const tableIndex = usesTableGuidance() ? reserveTableIndex() : null;
        if (usesTableGuidance() && tableIndex === null) return alert('空いている卓がありません。先に対戦結果を入力してください。');
        p1.status = 'playing'; p2.status = 'playing';
        const mid = 'm' + Date.now() + Math.random();
        state.matches.push(Object.assign({ id: mid, p1Id: id1, p2Id: id2, r1: false, r2: false, isFinal: true },
            usesTableGuidance() ? { tableIndex } : {}));
        save();
        showView('view-home');
    }

    // 2人の過去対戦回数を返す
    function headToHeadCount(id1, id2) {
        return state.history.filter(h =>
            (h.p1Id === id1 && h.p2Id === id2) || (h.p1Id === id2 && h.p2Id === id1)
        ).length;
    }

    // 直接対決の勝ち越し判定: id1の勝ち数 - id2の勝ち数（正=id1優勢, 負=id2優勢）
    function getHeadToHead(id1, id2) {
        let w1 = 0, w2 = 0;
        state.history.forEach(h => {
            if (h.isDraw) return;
            if ((h.p1Id === id1 && h.p2Id === id2) || (h.p1Id === id2 && h.p2Id === id1)) {
                if (h.winnerId === id1) w1++;
                else if (h.winnerId === id2) w2++;
            }
        });
        return w1 - w2;
    }

    function renderAll() {
        // ペア案・待機/休憩リストは refreshProposals に委譲（重複描画解消）
        refreshProposals();
        renderActiveMatches();
        renderRanking();
        renderLog();
        renderHome();
        renderNetlifyPublishPanel();
        // 設定タブが表示中のときだけsyncSettingsUIを実行
        const settingsView = document.getElementById('view-settings');
        if (settingsView && settingsView.classList.contains('active')) syncSettingsUI();
    }

    // --- 試合結果・ステータス操作 ---
    function finishMatch(mid, winId) {
        _finishMatchInternal(mid, winId);
    }
    function drawMatch(mid) {
        const m = state.matches.find(x => x.id === mid);
        if (!m) return;
        const historyEntry = {
            id: 'h' + Date.now() + Math.random(),
            winnerId: null, loserId: null,   // 引き分けはnull（バグ⑤修正）
            p1Id: m.p1Id, p2Id: m.p2Id,
            isDraw: true, endedAt: Date.now()
        };
        if (Number.isInteger(m.tableIndex)) {
            historyEntry.tableIndex = getMatchTableIndex(m);
            historyEntry.tableLabel = getTableLabel(getMatchTableIndex(m));
        }
        state.history.push(historyEntry);
        const p1 = state.participants.find(p => p.id === m.p1Id);
        const p2 = state.participants.find(p => p.id === m.p2Id);
        const mIdx = state.matches.findIndex(x => x.id === mid);
        if (p1) { p1.status = m.r1 ? 'resting' : 'waiting'; if (p1.status === 'waiting') p1.waitOrder = Date.now(); }
        if (p2) { p2.status = m.r2 ? 'resting' : 'waiting'; if (p2.status === 'waiting') p2.waitOrder = Date.now() + 10; }
        state.matches.splice(mIdx, 1);
        recalcStats(); save(); renderAll();
    }
    function _finishMatchInternal(mid, winId) {
        const mIdx = state.matches.findIndex(x => x.id === mid);
        if (mIdx === -1) return;
        const m = state.matches[mIdx];
        const losId = m.p1Id === winId ? m.p2Id : m.p1Id;
        const historyEntry = {
            id: 'h' + Date.now() + Math.random(),
            winnerId: winId, loserId: losId,
            p1Id: m.p1Id, p2Id: m.p2Id,
            isDraw: false, endedAt: Date.now()
        };
        if (Number.isInteger(m.tableIndex)) {
            historyEntry.tableIndex = getMatchTableIndex(m);
            historyEntry.tableLabel = getTableLabel(getMatchTableIndex(m));
        }
        state.history.push(historyEntry);

        const winner = state.participants.find(p => p.id === winId);
        const loser  = state.participants.find(p => p.id === losId);
        if (!winner || !loser) {
            // 参加者が削除済み等の不整合ケース: matchだけ除去してrecalcに委ねる
            state.matches.splice(mIdx, 1);
            recalcStats(); save(); renderAll(); return;
        }
        const r1Active = (winId === m.p1Id ? m.r1 : m.r2);
        const r2Active = (winId === m.p1Id ? m.r2 : m.r1);
        winner.status = r1Active ? 'resting' : 'waiting';
        loser.status  = r2Active ? 'resting' : 'waiting';
        if (winner.status === 'waiting') winner.waitOrder = Date.now();
        if (loser.status  === 'waiting') loser.waitOrder  = Date.now() + 10;

        // リーグ昇降格チェック
        // （recalcStats内で履歴から再計算される）
        state.matches.splice(mIdx, 1);
        recalcStats(); save(); renderAll();
    }

    function togglePlayerStatus(id, next) {
        const p = state.participants.find(x => x.id === id);
        if (!p || p.status === 'playing') return;
        p.status = next;
        if (next === 'waiting') p.waitOrder = Date.now();
        save(); renderAll();
    }
    function toggleR(mid, p) {
        const m = state.matches.find(x => x.id === mid);
        if (!m) return;
        if (p === 1) m.r1 = !m.r1; else m.r2 = !m.r2;
        save();
        renderActiveMatches();
    }

    function startSingleMatch(id1, id2, warn, preferredTableIndex) {
        const p1 = state.participants.find(p => p.id === id1);
        const p2 = state.participants.find(p => p.id === id2);
        if (!p1 || !p2) return false;
        // 既に対戦中の場合は弾く（更新前の案内ボタンを押した場合など）
        if (p1.status === 'playing' || p2.status === 'playing') {
            alert('すでに対戦中のメンバーがいます。「♻️ 更新」を押してください。');
            renderAll(); return false;
        }
        if (p1.familyTag && p1.familyTag === p2.familyTag && !confirm('家族同士ですが開始しますか？')) return false;
        if (warn && !confirm('直前の相手ですが開始しますか？')) return false;
        // 再戦チェック（手動マッチ・推奨ペア案内ボタン経由で呼ばれた場合）
        const h2h = headToHeadCount(id1, id2);
        if (h2h >= 1 && !confirm(`${p1.name} と ${p2.name} はすでに ${h2h} 回対戦しています。\n再戦として開始しますか？`)) return false;
        const tableIndex = usesTableGuidance() ? reserveTableIndex(preferredTableIndex) : null;
        if (usesTableGuidance() && tableIndex === null) {
            alert('空いている卓がありません。先に対戦結果を入力してください。');
            renderAll(); return false;
        }
        p1.status = 'playing'; p2.status = 'playing';
        const mid = 'm' + Date.now() + Math.random();
        state.matches.push(Object.assign({ id: mid, p1Id: id1, p2Id: id2, r1: false, r2: false },
            usesTableGuidance() ? { tableIndex } : {}));
        save();
        showView('view-home');
        return true;
    }

    function startBatchMatches() {
        // 一括案内で対戦に入れない人（待機のまま残る人）を事前に特定
        const matchedIds = new Set(batchSuggested.flatMap(p => [p.p1.id, p.p2.id]));
        const waiting = state.participants.filter(p => p.status === 'waiting');
        const unmatched = waiting.filter(p => !matchedIds.has(p.id));

        let msg = `${batchSuggested.length}試合を一括開始します。\n`;
        if (unmatched.length > 0) {
            msg += `\n⚠️ 以下の${unmatched.length}名は今回の対戦に入りません：\n`;
            msg += unmatched.map(p => `  ・${p.type === 'adult' ? '👤' : '🎒'}${p.name}（${totalWins(p)}勝）`).join('\n');
            msg += '\n\n（再戦なし・直前回避・家族タグ・異リーグなどによる除外）';
        }
        msg += '\n\n開始しますか？';

        if (!confirm(msg)) return;
        const base = Date.now();
        let started = 0;
        batchSuggested.forEach((p, idx) => {
            const pp1 = state.participants.find(x => x.id === p.p1.id);
            const pp2 = state.participants.find(x => x.id === p.p2.id);
            // 既にplayingになっている人は除外（二重登録防止）
            if (!pp1 || !pp2 || pp1.status === 'playing' || pp2.status === 'playing') return;
            const tableIndex = usesTableGuidance() ? reserveTableIndex(p.tableIndex) : null;
            if (usesTableGuidance() && tableIndex === null) return;
            pp1.status = 'playing'; pp2.status = 'playing';
            state.matches.push(Object.assign({ id: 'm' + (base + idx) + Math.random(), p1Id: p.p1.id, p2Id: p.p2.id, r1: false, r2: false },
                usesTableGuidance() ? { tableIndex } : {}));
            started++;
        });
        save(); showView('view-home');
    }

    function executeManualMatch() {
        syncManualSelectionUI();
        if (state.uiState.selectedIds.length === 2) {
            const started = startSingleMatch(state.uiState.selectedIds[0], state.uiState.selectedIds[1], false, getManualTableIndex());
            if (started) {
                state.uiState.selectedIds = [];
                save();
                syncManualSelectionUI();
                renderAll();
            }
        }
    }
    function toggleSelect(id) {
        normalizeManualSelection();
        if (state.uiState.selectedIds.includes(id)) {
            state.uiState.selectedIds = state.uiState.selectedIds.filter(x => x !== id);
        } else {
            if (state.uiState.selectedIds.length >= 2) {
                // 3人目タップ時は最初の人を外す旨を視覚的に示す（サイレント変更防止）
                const removed = state.participants.find(x => x.id === state.uiState.selectedIds[0]);
                state.uiState.selectedIds.shift();
                // トースト的なフィードバックは renderAll後に反映
            }
            state.uiState.selectedIds.push(id);
        }
        renderAll();
    }
    function clearManualSelection() { state.uiState.selectedIds = []; renderAll(); }

    // 履歴から全員の勝数・試合数・リーグを再計算
    function recalcStats() {
        // トースト用: リセット前の現在リーグを記憶
        state.participants.forEach(p => {
            p.wins = 0; p.matches = 0; p.draws = 0;
            p.currentStreak = 0; p.maxStreak = 0;
            p.lastOpponentId = null;
        });

        state.history.forEach(h => {
            const p1 = state.participants.find(x => x.id === h.p1Id);
            const p2 = state.participants.find(x => x.id === h.p2Id);
            if (h.isDraw) {
                // 両者が存在する場合のみ統計を更新（片方が削除されていても安全に処理）
                if (p1) { p1.matches++; p1.draws++; p1.currentStreak = 0; p1.lastOpponentId = p2 ? p2.id : p1.lastOpponentId; }
                if (p2) { p2.matches++; p2.draws++; p2.currentStreak = 0; p2.lastOpponentId = p1 ? p1.id : p2.lastOpponentId; }

            } else {
                const w = state.participants.find(x => x.id === h.winnerId);
                const l = state.participants.find(x => x.id === h.loserId);
                // 勝者・敗者それぞれ独立して処理（片方が削除済みでも残った方は正しく集計）
                if (w) {
                    w.wins++; w.matches++;
                    w.currentStreak++;
                    if (w.currentStreak > w.maxStreak) w.maxStreak = w.currentStreak;
                    if (l) w.lastOpponentId = l.id;
                }
                if (l) {
                    l.matches++;
                    l.currentStreak = 0;
                    if (w) l.lastOpponentId = w.id;
                }

            }
        });


    }

    function renderActiveMatches() {
        const list = document.getElementById('active-matches');
        list.innerHTML = '';
        if (state.participants.length === 0) {
            list.innerHTML = `<div class="card" style="text-align:center;color:#aaa;padding:40px 20px;">
                <div style="font-size:40px;margin-bottom:12px;">👥</div>
                <div style="font-weight:bold;margin-bottom:8px;">まだ参加者がいません</div>
                <button class="btn btn-primary" style="width:auto;padding:12px 24px;font-size:16px;" onclick="showView('view-settings')">⚙️ 設定へ</button>
            </div>`;
            return;
        }
        if (state.matches.length === 0) {
            const waitCount = state.participants.filter(p=>p.status==='waiting').length;
            list.innerHTML = `<div class="card" style="text-align:center;color:#aaa;padding:30px;">
                <div style="font-size:30px;margin-bottom:8px;">⚔️</div>
                <div style="font-weight:bold;margin-bottom:6px;">対戦中の試合はありません</div>
                <div style="font-size:13px;margin-bottom:16px;">
                    ${waitCount >= 2
                        ? `待機中 ${waitCount}人 → ⚔️案内タブで「♻️ 更新」を押してペアを組んでください`
                        : `⚔️案内タブからマッチングを開始してください`}
                </div>
                <button class="btn btn-primary" style="width:auto;padding:12px 24px;font-size:16px;" onclick="showView('view-home')">⚔️ 案内タブへ</button>
            </div>`;
            return;
        }
        state.matches.forEach((m, idx) => {
            const p1 = state.participants.find(x => x.id === m.p1Id);
            const p2 = state.participants.find(x => x.id === m.p2Id);
            if (!p1 || !p2) return;
            const tableIndex = getMatchTableIndex(m, idx);
            const tableLabel = getTableLabel(tableIndex);
            const tablePanel = Number.isInteger(m.tableIndex)
                ? `<div style="display:flex;align-items:center;justify-content:center;gap:10px;margin:-2px 0 14px;padding:10px 12px;border:2px solid var(--primary);border-radius:8px;background:#edf5f1;color:var(--dark);">
                    <span style="font-size:12px;font-weight:900;color:#66716f;">対戦卓</span>
                    <span style="font-size:24px;font-weight:1000;line-height:1;" title="${getTableTitle(tableIndex)}">${tableLabel}</span>
                </div>`
                : '';
            const isFinal = m.isFinal ? 'border: 3px solid var(--final-gold);' : '';
            const finalLabel = m.isFinal ? `<div style="text-align:center;margin-bottom:8px;"><span class="final-badge">🏆 最強決定戦</span></div>` : '';
            list.innerHTML += `<div class="card" style="${isFinal}">
                ${finalLabel}
                ${tablePanel}
                <div style="display:grid; grid-template-columns: 1fr 50px 1fr; gap:12px; text-align:center;">
                    <div>
                        <b style="font-size:18px;">${p1.name}</b>
                        <div style="font-size:12px;color:#888;">${totalPoints(p1)}pt / ${totalWins(p1)}勝</div>
                        <div class="rest-toggle ${m.r1 ? 'active' : ''}" onclick="toggleR('${m.id}',1)">次は休</div>
                    </div>
                    <div style="align-self:center; color:red; font-weight:bold; font-size:20px;">VS</div>
                    <div>
                        <b style="font-size:18px;">${p2.name}</b>
                        <div style="font-size:12px;color:#888;">${totalPoints(p2)}pt / ${totalWins(p2)}勝</div>
                        <div class="rest-toggle ${m.r2 ? 'active' : ''}" onclick="toggleR('${m.id}',2)">次は休</div>
                    </div>
                </div>
                <div style="display:grid; grid-template-columns: 1fr auto 1fr; gap:8px; margin-top:12px; align-items:center;">
                    <button class="btn btn-primary" style="margin:0;padding:14px 8px;font-size:16px;" onclick="finishMatch('${m.id}','${p1.id}')">🏅 ${p1.name}勝</button>
                    <button onclick="drawMatch('${m.id}')" style="background:none;border:1px solid #ddd;border-radius:8px;padding:6px 8px;font-size:11px;color:#bbb;cursor:pointer;white-space:nowrap;line-height:1.3;">🤝<br>引分</button>
                    <button class="btn btn-primary" style="margin:0;padding:14px 8px;font-size:16px;" onclick="finishMatch('${m.id}','${p2.id}')">🏅 ${p2.name}勝</button>
                </div>
                <button class="btn btn-outline" style="font-size:12px;border:none;color:#bbb;margin-top:8px;"
                    onclick="cancelActive('${m.id}')">× 消去</button>
            </div>`;
        });
    }
    function cancelActive(mid) {
        if (confirm('消去しますか？')) {
            const m = state.matches.find(x => x.id === mid);
            if (!m) return;
            const nowCA = Date.now();
            state.participants.forEach((p, pi) => {
                if (p.id === m.p1Id) { p.status = 'waiting'; p.waitOrder = nowCA; }
                if (p.id === m.p2Id) { p.status = 'waiting'; p.waitOrder = nowCA + 10; }
            });
            state.matches = state.matches.filter(x => x.id !== mid);
            save(); renderAll();
        }
    }

    function setRankTab(tab) {
        tab = 'current';
        state.uiState.rankTab = tab;
        ['current','total','history'].forEach(t => {
            const btn = document.getElementById('tab-' + t);
            if (!btn) return;
            const active = t === tab;
            btn.style.background = active ? 'var(--primary)' : 'white';
            btn.style.color      = active ? 'white' : '#888';
            btn.style.borderColor= active ? 'var(--primary)' : '#ddd';
        });
        // 切り替えバーは今回タブのみ表示
        const bar = document.getElementById('rank-target-toggle-bar');
        if (bar) bar.style.display = tab === 'current' ? 'flex' : 'none';
        _syncRankTargetButtons(state.settings.rankTarget || 'student');
        renderRanking();
    }

    function renderRanking() {
        const tab = 'current';
        state.uiState.rankTab = 'current';
        const rankTable   = document.querySelector('.rank-table');
        const histPanel   = document.getElementById('tournament-history-panel');
        if (!rankTable || !histPanel) return;

        if (tab === 'history') {
            rankTable.closest('.card').style.display = 'none';
            histPanel.style.display = 'block';
            renderTournamentHistory();
            return;
        }
        rankTable.closest('.card').style.display = '';
        histPanel.style.display = 'none';

        const body = document.getElementById('ranking-body');
        const head = document.getElementById('ranking-head');
        body.innerHTML = '';

        if (tab === 'total') {
            // ── 通算順位（名前ベース・過去大会 + 今回） ─────────
            head.innerHTML = '<tr><th>位</th><th>名前</th><th>通算勝</th><th>通算試合</th><th>勝率</th><th>参加</th></tr>';

            // 全大会に登場した名前を収集
            const nameSet = new Set();
            state.tournaments.forEach(t => t.results.forEach(r => nameSet.add(r.name)));
            state.participants.forEach(p => nameSet.add(p.name));

            const allNames = [...nameSet].map(name => {
                const career = getCareerByName(name);
                const cur = state.participants.find(p => p.name === name);
                const curW = cur ? totalWins(cur) : 0;
                const curM = cur ? totalMatches(cur) : 0;
                const curD = cur ? totalDraws(cur) : 0;
                const type = cur ? cur.type : (state.tournaments.find(t => t.results.find(r => r.name === name && r.type === 'adult')) ? 'adult' : 'student');
                return {
                    name, type,
                    gw: career.wins + curW,
                    gm: career.matches + curM,
                    gd: career.draws + curD,
                    count: career.count + (curM > 0 ? 1 : 0)
                };
            }).filter(x => x.gm > 0)
              .sort((a, b) => b.gw - a.gw || (b.gm > 0 ? b.gw/b.gm : 0) - (a.gm > 0 ? a.gw/a.gm : 0));

            let cRank = 0;
            allNames.forEach(x => {
                const isAdult = x.type === 'adult';
                const rDisp = isAdult ? '-' : ++cRank;
                const rate = x.gm > 0 ? Math.round(x.gw / x.gm * 100) : 0;
                body.innerHTML += `<tr class="${isAdult ? 'row-adult-rank' : ''}">
                    <td>${rDisp}</td>
                    <td style="text-align:left;"><b>${isAdult ? '👤' : '🎒'}${x.name}</b></td>
                    <td><b>${x.gw}</b></td>
                    <td>${x.gm}</td>
                    <td><span class="points-badge" style="font-size:12px;">${rate}%</span></td>
                    <td style="font-size:13px;color:#888;">${x.count}回</td>
                </tr>`;
            });
            if (allNames.length === 0) {
                body.innerHTML = '<tr><td colspan="6" style="text-align:center;color:#aaa;padding:30px;">まだ大会記録がありません</td></tr>';
            }
        } else {
            // ── 今回順位 ─────────────────────────────────────
            const criteria = state.settings.rankCriteria || ['wins','streak','h2h','omw'];
            const rankTarget = state.settings.rankTarget || 'student';
            head.innerHTML = '<tr><th>位</th><th>名前</th><th>勝敗</th><th>最大連勝</th><th>オポ</th><th>管理</th></tr>';

            // 全員をソート（子供のみ or 全員）
            const allForSort = rankTarget === 'all'
                ? [...state.participants]
                : [...state.participants].filter(p => p.type === 'student')
                    .concat(state.participants.filter(p => p.type === 'adult'));

            const sorted = allForSort.sort((a, b) => {
                // 子供のみ表示時: 大人は後ろ
                if (rankTarget === 'student' && a.type !== b.type) return a.type === 'adult' ? 1 : -1;
                for (const c of criteria) {
                    if (c === 'wins')   { const d = totalWins(b)-totalWins(a);           if (d) return d; }
                    if (c === 'streak') { const d = totalMaxStreak(b)-totalMaxStreak(a); if (d) return d; }
                    if (c === 'h2h')    { const d = getHeadToHead(a.id, b.id);           if (d) return -d; }
                    if (c === 'omw')    { const d = compareOppoMetrics(a, b);            if (d) return d; }
                }
                return 0;
            });

            let childRank = 0;
            sorted.forEach(p => {
                const isAdult = p.type === 'adult';
                const w = totalWins(p), m = totalMatches(p), losses = Math.max(0, m - w), maxStreak = totalMaxStreak(p);
                const omwDisplay = Math.round(calcOMW(p) * 100);

                if (isAdult && rankTarget === 'student') {
                    // 子供のみモード：大人は薄く別区分として最後尾に表示
                    body.innerHTML += `<tr class="row-adult-rank">
                        <td style="color:#bbb;">—</td>
                        <td style="text-align:left;color:#aaa;">👤 ${p.name}</td>
                        <td style="color:#aaa;">${w}勝${losses}敗</td>
                        <td style="color:#aaa;">${maxStreak}</td>
                        <td style="color:#aaa;font-size:12px;">OMW ${omwDisplay}%</td>
                        <td><button class="status-btn" onclick="openEdit('${p.id}')">修正</button></td>
                    </tr>`;
                } else if (isAdult && rankTarget === 'all') {
                    // 全員モード：大人は順位数字なし・背景グレー・成績は表示
                    body.innerHTML += `<tr class="row-adult-rank">
                        <td style="color:#aaa;font-size:12px;">👤</td>
                        <td style="text-align:left;"><b style="cursor:pointer;color:#888;text-decoration:underline dotted;" onclick="openPlayerDetail('${p.id}')">${p.name}</b></td>
                        <td><b style="color:#888;">${w}勝${losses}敗</b></td>
                        <td style="color:#aaa;">${maxStreak}</td>
                        <td><span style="background:#ddd;color:#888;border-radius:20px;padding:2px 8px;font-size:12px;">OMW ${omwDisplay}%</span></td>
                        <td><button class="status-btn" onclick="openEdit('${p.id}')">修正</button></td>
                    </tr>`;
                } else {
                    // 子供：通常の順位表示
                    childRank++;
                    const isTop = childRank === 1;
                    body.innerHTML += `<tr class="${isTop ? 'row-rank-1' : ''}">
                        <td>${isTop ? '🥇' : childRank}</td>
                        <td style="text-align:left;"><b style="cursor:pointer;color:var(--primary);text-decoration:underline dotted;" onclick="openPlayerDetail('${p.id}')">${p.name}</b></td>
                        <td><b>${w}勝${losses}敗</b></td>
                        <td>${maxStreak}</td>
                        <td><span class="points-badge" style="font-size:12px;">OMW ${omwDisplay}%</span></td>
                        <td><button class="status-btn" onclick="openEdit('${p.id}')">修正</button></td>
                    </tr>`;
                }
            });
        }
    }

    function renderTournamentHistory() {
        const panel = document.getElementById('tournament-history-panel');
        if (state.tournaments.length === 0) {
            panel.innerHTML = '<div class="card" style="text-align:center;color:#aaa;padding:30px;">まだ終了した大会はありません</div>';
            return;
        }
        panel.innerHTML = '';
        // 新しい順に表示
        [...state.tournaments].reverse().forEach(t => {
            const sorted = [...t.results]
                .filter(r => r.matches > 0)
                .sort((a, b) => b.wins - a.wins);
            const rows = sorted.map((r, i) =>
                `<tr><td>${i + 1}</td><td style="text-align:left;">${r.name}</td><td><b>${r.wins}</b></td><td>${r.matches}戦</td></tr>`
            ).join('');
            panel.innerHTML += `<div class="card" style="margin-bottom:14px;">
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
                    <span style="font-size:18px;font-weight:900;">第${t.no}回大会</span>
                    <span style="font-size:13px;color:#aaa;">${t.date}</span>
                </div>
                <table class="rank-table"><thead><tr><th>位</th><th>名前</th><th>勝</th><th>試合</th></tr></thead>
                <tbody>${rows}</tbody></table>
            </div>`;
        });
    }

    function openPlayerDetail(id) {
        const p = state.participants.find(x => x.id === id);
        if (!p) return;

        const myHistory = state.history.filter(h => h.p1Id === id || h.p2Id === id);
        const w = totalWins(p), m = totalMatches(p);
        const career = getCareerByName(p.name);
        const gw = w + career.wins, gm = m + career.matches;
        const omwScore = Math.round(calcOMW(p) * 100);
        const cumPts = calcOppCumPoints(p);
        const avgOmwScore = Math.round(calcAverageOMW(p) * 1000) / 10;
        const oppo = getOppoBreakdown(p);
        const tourCount = career.count + (m > 0 ? 1 : 0);

        document.getElementById('detail-name').textContent = (p.type === 'adult' ? '👤' : '🎒') + p.name;
        document.getElementById('detail-summary').textContent =
            `今回 ${w}勝 ${m - w}敗 / ${m}戦　通算 ${gw}勝 / ${gm}戦`;

        const list = document.getElementById('detail-list');
        list.innerHTML = '';

        // 通算サマリーカード
        if (state.tournaments.length > 0 || gm > 0) {
            const gRate = gm > 0 ? Math.round(gw / gm * 100) : 0;
            list.innerHTML += `<div style="background:linear-gradient(135deg,#1e2230,#2c3e50);color:white;border-radius:14px;padding:14px 18px;margin-bottom:16px;">
                <div style="font-size:13px;color:#aaa;margin-bottom:6px;">📊 通算成績</div>
                <div style="display:flex;gap:20px;font-weight:bold;font-size:16px;">
                    <span>${gw}勝 / ${gm}戦</span>
                    <span style="color:var(--final-gold);">${gRate}%</span>
                    <span style="color:#aaa;font-size:13px;">${tourCount}大会参加</span>
                </div>
            </div>`;

            // 大会別成績（過去）
            const pastRows = state.tournaments.map(t => {
                const r = t.results.find(r => r.name === p.name);
                if (!r) return '';
                return `<div style="display:flex;justify-content:space-between;padding:8px 0;border-bottom:1px solid #eee;font-size:14px;">
                    <span style="color:#888;">第${t.no}回 <span style="font-size:12px;">${t.date}</span></span>
                    <span><b>${r.wins}勝</b> / ${r.matches}戦</span>
                </div>`;
            }).join('');
            if (pastRows || m > 0) {
                list.innerHTML += `<div class="card" style="padding:14px 18px;margin-bottom:16px;">
                    <div style="font-size:13px;font-weight:bold;color:#888;margin-bottom:8px;">大会別成績</div>
                    ${pastRows}
                    ${m > 0 ? `<div style="display:flex;justify-content:space-between;padding:8px 0;font-size:14px;font-weight:bold;color:var(--primary);">
                        <span>今回（第${state.currentTournament}回）</span>
                        <span>${w}勝 / ${m}戦</span>
                    </div>` : ''}
                </div>`;
            }
        }

        const oppRows = oppo.opponents.length
            ? oppo.opponents.map((o, idx) => `
                <div style="display:grid;grid-template-columns:34px 1fr auto auto;gap:8px;align-items:center;padding:7px 0;border-bottom:1px solid var(--line-soft);font-size:13px;">
                    <span style="color:#9aa7a3;font-weight:bold;">${idx + 1}</span>
                    <span style="font-weight:bold;">${o.name}</span>
                    <span style="color:#66716f;">${o.wins}勝/${o.matches}戦</span>
                    <span style="font-weight:bold;color:var(--primary);">${Math.round(o.winRate * 100)}%</span>
                </div>`).join('')
            : '<div style="color:#aaa;font-size:13px;padding:8px 0;">対象になる対戦相手はまだいません</div>';
        const defeatedRows = oppo.defeatedOpponents.length
            ? oppo.defeatedOpponents.map(o => `<span style="display:inline-block;background:#edf5f1;border:1px solid var(--line-soft);border-radius:999px;padding:4px 9px;margin:3px;font-size:12px;">${o.name} ${o.wins}勝</span>`).join('')
            : '<span style="color:#aaa;font-size:13px;">勝利した相手はまだいません</span>';

        list.innerHTML += `<div class="card" style="padding:14px 18px;margin-bottom:16px;">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:10px;">
                <div>
                    <div style="font-size:13px;font-weight:bold;color:#66716f;">オポ指標</div>
                    <div style="font-size:11px;color:#9aa7a3;">順位の主軸ではなく、同率時の補助指標です</div>
                </div>
                <div style="font-size:12px;color:#9aa7a3;">タップ詳細</div>
            </div>
            <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:12px;">
                <div style="background:#f4f7f4;border-radius:8px;padding:10px;text-align:center;">
                    <div style="font-size:11px;color:#888;">OMW%</div>
                    <div style="font-size:20px;font-weight:900;color:var(--primary);">${omwScore}</div>
                </div>
                <div style="background:#f4f7f4;border-radius:8px;padding:10px;text-align:center;">
                    <div style="font-size:11px;color:#888;">勝手累点</div>
                    <div style="font-size:20px;font-weight:900;color:var(--primary);">${cumPts}</div>
                </div>
                <div style="background:#f4f7f4;border-radius:8px;padding:10px;text-align:center;">
                    <div style="font-size:11px;color:#888;">平均OMW%</div>
                    <div style="font-size:20px;font-weight:900;color:var(--primary);">${avgOmwScore}</div>
                </div>
            </div>
            <details>
                <summary style="cursor:pointer;font-size:13px;font-weight:bold;color:var(--primary);padding:6px 0;">OMW%の対象相手を見る</summary>
                <div style="margin-top:8px;">${oppRows}</div>
            </details>
            <details style="margin-top:8px;">
                <summary style="cursor:pointer;font-size:13px;font-weight:bold;color:var(--primary);padding:6px 0;">勝手累点の対象を見る</summary>
                <div style="margin-top:6px;">${defeatedRows}</div>
            </details>
        </div>`;

        if (myHistory.length === 0) {
            list.innerHTML += '<div style="text-align:center;color:#aaa;padding:30px 0;">今回の対戦履歴はありません</div>';
        } else {
            list.innerHTML += `<div style="font-size:13px;font-weight:bold;color:#888;margin:8px 0 10px;">今回（第${state.currentTournament}回）の対戦</div>`;
            myHistory.forEach((h, idx) => {
                const opponentId = h.p1Id === id ? h.p2Id : h.p1Id;
                const opp = state.participants.find(x => x.id === opponentId);
                const oppName = opp ? opp.name : '（不明）';
                const t = new Date(h.endedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

                let resultIcon, resultColor, resultText;
                if (h.isDraw) {
                    resultIcon = '▲';
                    resultColor = '#bbb';
                    resultText = '';
                } else if (h.winnerId === id) {
                    resultIcon = '🔴';
                    resultColor = '#e63946';
                    resultText = '';
                } else {
                    resultIcon = '✕';
                    resultColor = '#999';
                    resultText = '';
                }

                list.innerHTML += `
                <div style="display:flex;align-items:center;gap:14px;padding:14px 16px;background:white;border-radius:14px;margin-bottom:10px;box-shadow:0 2px 8px rgba(0,0,0,0.06);">
                    <div style="font-size:13px;color:#aaa;min-width:38px;font-weight:bold;">${idx + 1}戦目</div>
                    <div style="font-size:28px;line-height:1;min-width:32px;text-align:center;color:${resultColor};font-weight:900;">${resultIcon}</div>
                    <div style="flex:1;">
                        <div style="font-size:18px;font-weight:900;">${oppName}</div>
                        <div style="font-size:12px;color:#bbb;margin-top:2px;">${t}</div>
                    </div>
                </div>`;
            });
        }

        // 対戦中の試合があれば表示
        const liveMatch = state.matches.find(m => m.p1Id === id || m.p2Id === id);
        if (liveMatch) {
            const oppId = liveMatch.p1Id === id ? liveMatch.p2Id : liveMatch.p1Id;
            const opp = state.participants.find(x => x.id === oppId);
            list.innerHTML += `
            <div style="display:flex;align-items:center;gap:14px;padding:14px 16px;background:#fff3cd;border-radius:14px;margin-bottom:10px;border:2px solid var(--warning);">
                <div style="font-size:13px;color:#aaa;min-width:38px;font-weight:bold;">${myHistory.length + 1}戦目</div>
                <div style="font-size:22px;min-width:32px;text-align:center;">⚔️</div>
                <div style="flex:1;">
                    <div style="font-size:18px;font-weight:900;">${opp ? opp.name : '（不明）'}</div>
                    <div style="font-size:12px;color:#f5a623;margin-top:2px;font-weight:bold;">対戦中…</div>
                </div>
            </div>`;
        }

        document.getElementById('player-detail-overlay').dataset.playerId = id;
        document.getElementById('player-detail-overlay').style.display = 'flex';
    }

    function closePlayerDetail() {
        document.getElementById('player-detail-overlay').style.display = 'none';
    }

    function copyPlayerDetail() {
        const nameEl = document.getElementById('detail-name');
        const summaryEl = document.getElementById('detail-summary');
        // 名前からアイコン除去
        const name = nameEl.textContent.replace(/^(?:👤|🎒)\s*/, '');
        const summary = summaryEl.textContent;

        // 現在表示中のプレイヤーIDを取得
        const pid = document.getElementById('player-detail-overlay').dataset.playerId;
        const myHistory = state.history.filter(h => h.p1Id === pid || h.p2Id === pid);

        let text = `【${name}の対戦結果】\n`;
        text += `${summary}\n`;
        text += `─────────────\n`;

        myHistory.forEach((h, idx) => {
            const oppId = h.p1Id === pid ? h.p2Id : h.p1Id;
            const opp = state.participants.find(x => x.id === oppId);
            const oppName = opp ? opp.name : '（不明）';
            let mark;
            if (h.isDraw)          mark = '▲';
            else if (h.winnerId === pid) mark = '○';
            else                   mark = '×';
            text += `${idx + 1}戦目 ${mark} ${oppName}\n`;
        });

        // 対戦中チェック
        const liveMatch = state.matches.find(m => m.p1Id === pid || m.p2Id === pid);
        if (liveMatch) {
            const oppId = liveMatch.p1Id === pid ? liveMatch.p2Id : liveMatch.p1Id;
            const opp = state.participants.find(x => x.id === oppId);
            text += `${myHistory.length + 1}戦目 ⚔️ ${opp ? opp.name : '（不明）'}（対戦中）\n`;
        }

        const btn = document.getElementById('copy-detail-btn');
        if (navigator.clipboard) {
            navigator.clipboard.writeText(text).then(() => {
                btn.textContent = '✅ コピー完了';
                setTimeout(() => { btn.textContent = '📋 コピー'; }, 2000);
            });
        } else {
            const area = document.createElement('textarea');
            area.value = text;
            document.body.appendChild(area);
            area.select();
            document.execCommand('copy');
            document.body.removeChild(area);
            btn.textContent = '✅ コピー完了';
            setTimeout(() => { btn.textContent = '📋 コピー'; }, 2000);
        }
    }

    function setEditType(t) {
        state.uiState.editType = t;
        const isStu = t === 'student';
        const btnStu = document.getElementById('edit-type-student');
        const btnAdl = document.getElementById('edit-type-adult');
        if (btnStu) { btnStu.style.background = isStu ? 'var(--primary)' : 'white'; btnStu.style.color = isStu ? 'white' : '#888'; btnStu.style.borderColor = isStu ? 'var(--primary)' : '#ddd'; }
        if (btnAdl) { btnAdl.style.background = !isStu ? 'var(--dark)' : 'white'; btnAdl.style.color = !isStu ? 'white' : '#888'; btnAdl.style.borderColor = !isStu ? 'var(--dark)' : '#ddd'; }
    }

    function openEdit(id) {
        currentEditId = id;
        const p = state.participants.find(x => x.id === id);
        document.getElementById('edit-p-name').value = p.name;
        state.uiState.editTag  = p.familyTag;
        state.uiState.editType = p.type;
        setEditType(p.type);
        document.getElementById('edit-overlay').style.display = 'flex';
        document.querySelectorAll('#edit-tag-selector .tag-opt').forEach(opt => {
            opt.classList.toggle('active', opt.textContent === state.uiState.editTag);
        });
    }
    function commitEdit() {
        const p = state.participants.find(x => x.id === currentEditId);
        if (!p) return;
        if (p.status === 'playing') return alert('対戦中のため修正できません。試合結果を入力してから変更してください。');
        const name = normalizeDisplayText(document.getElementById('edit-p-name').value);
        if (!name) return alert('名前を入力してください');
        if (state.participants.some(x => x.id !== p.id && x.name === name)) {
            return alert('同じ名前の参加者がいます。通算成績が混ざらないよう、区別できる名前にしてください。');
        }
        p.name = name;
        p.type = state.uiState.editType || p.type;
        p.familyTag = state.uiState.editTag ? normalizeDisplayText(state.uiState.editTag) : null;
        save(); closeEdit(); renderAll();
    }
    function closeEdit() { document.getElementById('edit-overlay').style.display = 'none'; }
    function deletePlayer() {
        const p = state.participants.find(x => x.id === currentEditId);
        if (!p) return;
        if (p.status === 'playing') return alert('対戦中のため削除できません。試合結果を入力してから削除してください。');
        const hasHistory = state.history.some(h => h.p1Id === p.id || h.p2Id === p.id);
        if (hasHistory) return alert('対戦履歴がある参加者は削除できません。名前・区分・タグの修正のみ行えます。');
        if (confirm('削除しますか？')) {
            state.participants = state.participants.filter(x => x.id !== currentEditId);
            save(); closeEdit(); renderAll();
        }
    }

    function renderLog() {
        const log = document.getElementById('history-log');
        log.innerHTML = '';
        if (state.history.length === 0) {
            log.innerHTML = '<div class="p-item" style="color:#aaa;justify-content:center;">履歴はありません</div>';
            return;
        }
        state.history.slice().reverse().forEach(h => {
            const p1 = state.participants.find(x => x.id === h.p1Id);
            const p2 = state.participants.find(x => x.id === h.p2Id);
            if (!p1 || !p2) return;
            const t = new Date(h.endedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
            const winner = h.isDraw ? null : state.participants.find(x => x.id === h.winnerId);
            const label = h.isDraw
                ? `${p1.name} vs ${p2.name}`
                : `<b>${winner ? winner.name : '?'}</b> 勝 vs ${winner ? (winner.id === p1.id ? p2.name : p1.name) : '?'}`;
            const tableText = getTableHistoryPrefix(h);
            log.innerHTML += `<div class="p-item" style="font-size:14px;">
                <span style="color:#aaa;">[${t}]</span>&nbsp;${tableText}${label}
                <button class="status-btn" style="color:var(--danger);margin-left:8px;" onclick="undoH('${h.id}')">Undo</button>
            </div>`;
        });
    }
    function undoH(hid) {
        if (!confirm('この結果を取り消しますか？')) return;
        const h = state.history.find(x => x.id === hid);
        if (h) {
            // この試合が「その人の最後の試合」である場合のみ waitOrder をリセット
            // （より新しい試合がある人のステータスを誤って変更しない）
            [h.p1Id, h.p2Id].forEach(pid => {
                const p = state.participants.find(x => x.id === pid);
                if (!p || p.status === 'playing') return;
                // historyの中で、このhid以降に同じpidが登場するか確認
                const hidIdx = state.history.findIndex(x => x.id === hid);
                const hasNewerMatch = state.history.slice(hidIdx + 1).some(
                    x => x.p1Id === pid || x.p2Id === pid
                );
                if (!hasNewerMatch) {
                    p.status = 'waiting';
                    p.waitOrder = Date.now();
                }
            });
        }
        state.history = state.history.filter(x => x.id !== hid);
        recalcStats(); save(); renderAll();
    }

    // ── 大会終了 ──────────────────────────────────────────────
    function closeTournament() {
        if (state.matches.length > 0) {
            alert('対戦中の試合があります。全て結果入力してから終了してください。');
            return;
        }
        const eName = state.settings.eventName || 'この大会';
        if (!confirm(`「${eName}」を終了して次の大会を始めますか？\n\n引継ぎCSVが自動でダウンロードされます。`)) return;

        // スナップショット保存（今回の成績のみ）
        const snapshot = {
            no: state.currentTournament,
            date: new Date().toLocaleDateString('ja-JP'),
            results: state.participants.map(p => ({
                name: p.name, type: p.type,
                wins: p.wins || 0,
                losses: Math.max(0, (p.matches || 0) - (p.wins || 0) - (p.draws || 0)),
                matches: p.matches || 0,
                draws: p.draws || 0,
                maxStreak: p.maxStreak || 0
            })).filter(r => r.matches > 0)
        };
        // 引継ぎCSVは、過去大会 + まだ tournaments に入れていない今回成績で集計する。
        // snapshot追加後に出力すると今回成績が二重加算されるため、必ず先に出力する。
        _exportCarryOverCsv(`gunslinger_第${state.currentTournament}回終了_引継ぎ.csv`);
        state.tournaments.push(snapshot);

        // リセット
        state.history = [];
        state.matches = [];
        state.participants = [];
        state.currentTournament++;
        state.uiState.rankTab = 'current';
        state.uiState.selectedIds = [];
        state.settings.awardEventName = '';
        state.settings.publicResultUrl = '';
        state.settings.lastNetlifyZipName = '';
        save();
        alert(`「${eName}」を保存しました ✅\n引継ぎCSVをダウンロードしました。\n\n次回はCSVを読み込んで参加者を登録してください。`);
        renderAll();
    }

    // 引継ぎCSV出力（通算成績込み）
    function _exportCarryOverCsv(filename) {
        // 全大会に登場した名前 + 今回の参加者を統合
        const nameMap = new Map();
        state.tournaments.forEach(t => {
            t.results.forEach(r => {
                if (!nameMap.has(r.name)) nameMap.set(r.name, { type: r.type, familyTag: '' });
            });
        });
        state.participants.forEach(p => nameMap.set(p.name, { type: p.type, familyTag: p.familyTag || '' }));

        let c = "名前,区分,タグ,通算勝数,通算負け数,通算試合数,通算引分数,通算最大連勝\n";
        nameMap.forEach((info, name) => {
            const career = getCareerByName(name);
            const cur = state.participants.find(p => p.name === name);
            // 今回の成績（wins/matches/draws のみ）＋ 過去全大会の通算
            const gw = (cur ? (cur.wins || 0) : 0) + career.wins;
            const gm = (cur ? (cur.matches || 0) : 0) + career.matches;
            const gd = (cur ? (cur.draws || 0) : 0) + career.draws;
            const gl = Math.max(0, gm - gw - gd);
            const gs = Math.max(cur ? (cur.maxStreak || 0) : 0, career.maxStreak || 0);
            c += [
                _csvCell(name),
                _csvCell(info.type === 'adult' ? '大人' : '小中学生'),
                _csvCell(info.familyTag),
                gw, gl, gm, gd, gs
            ].join(',') + '\n';
        });
        const blob = new Blob(["\uFEFF" + c], { type: 'text/csv' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = filename || 'gunslinger_引継ぎ.csv';
        a.click();
    }

    function _csvCell(value) {
        const s = String(value ?? '');
        return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    }

    function _parseCsvLine(line) {
        const cols = [];
        let cur = '', quoted = false;
        for (let i = 0; i < line.length; i++) {
            const ch = line[i];
            if (quoted) {
                if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
                else if (ch === '"') quoted = false;
                else cur += ch;
            } else {
                if (ch === '"') quoted = true;
                else if (ch === ',') { cols.push(cur); cur = ''; }
                else cur += ch;
            }
        }
        cols.push(cur);
        return cols;
    }

    function handleCsv(e, full) {
        const file = e.target.files && e.target.files[0];
        e.target.value = '';
        if (!file) return;
        const r = new FileReader();
        r.onload = (ev) => {
            const lines = ev.target.result.split(/\r?\n/);
            // ヘッダ行でフォーマット自動判定
            const header = (lines[0] || '').replace(/^\uFEFF/, '').trim().toLowerCase();
            const isCarryOver = header.includes('通算');
            let imported = 0, skipped = 0;

            lines.forEach((line, i) => {
                if (i === 0) return;
                if (!line.trim()) return;
                const cols = _parseCsvLine(line);
                const name = normalizeDisplayText((cols[0] || '').replace(/^\uFEFF/, ''));
                if (!name) return;
                if (state.participants.some(x => x.name === name)) { skipped++; return; }

                const p = {
                    id: 'p' + Date.now() + '_' + i + '_' + Math.random().toString(36).slice(2),
                    name, type: (cols[1] || '').includes('大') ? 'adult' : 'student',
                    familyTag: normalizeDisplayText(cols[2] || '') || null,
                    status: 'waiting', currentStreak: 0,
                    wins: 0, draws: 0, matches: 0, maxStreak: 0,
                            waitOrder: Date.now() + i, lastOpponentId: null,
                };

                if (isCarryOver) {
                    // 引継ぎCSV: 名前,区分,タグ,通算勝数,通算負け数,通算試合数,通算引分数,通算最大連勝
                    // 今回の成績は必ず0からスタート。通算のみtournamentsに保存。
                    const gw = parseInt(cols[3]) || 0;
                    const newFormat = header.includes('通算負け');
                    const gl = newFormat ? (parseInt(cols[4]) || 0) : 0;
                    const gm = newFormat ? (parseInt(cols[5]) || 0) : (parseInt(cols[4]) || 0);
                    const gd = newFormat ? (parseInt(cols[6]) || 0) : (parseInt(cols[5]) || 0);
                    const gs = newFormat ? (parseInt(cols[7]) || 0) : 0;
                    if (gm > 0) {
                        // localStorageに既に同名の通算記録がある場合は上書きしない
                        const existingCareer = getCareerByName(name);
                        if (existingCareer.matches === 0) {
                            let carryEntry = state.tournaments.find(t => t.no === 0);
                            if (!carryEntry) {
                                carryEntry = { no: 0, date: '引継ぎ', results: [] };
                                state.tournaments.unshift(carryEntry);
                            }
                            // 重複登録を防ぐ
                            if (!carryEntry.results.find(r => r.name === name)) {
                                carryEntry.results.push({ name, type: p.type, wins: gw, losses: gl, matches: gm, draws: gd, maxStreak: gs });
                            }
                        }
                    }
                }
                state.participants.push(p);
                imported++;
            });
            save(); renderAll(); alert(`引き継ぎ登録完了\n登録: ${imported}人${skipped ? `\n重複スキップ: ${skipped}人` : ''}`);
        };
        r.readAsText(file);
    }

    function downloadCsv() {
        _exportCarryOverCsv(`gunslinger_第${state.currentTournament}回_引継ぎ.csv`);
    }

    function copyRank() {
        savePostTitle();
        const t = buildRankText('post');
        showShareTextModal(t);
    }

    function showShareTextModal(text) {
        const modal = document.getElementById('share-text-modal');
        const area = document.getElementById('share-textarea');
        const status = document.getElementById('share-copy-status');
        if (!modal || !area) return fallbackCopy(text);
        area.value = text;
        modal.style.display = 'flex';
        setTimeout(() => { area.focus(); area.select(); }, 50);
        if (navigator.clipboard) {
            navigator.clipboard.writeText(text)
                .then(() => { if (status) status.textContent = 'クリップボードにもコピーしました。うまく貼れない時は下のテキストを手動コピーしてください。'; })
                .catch(() => { if (status) status.textContent = '自動コピーできませんでした。下のテキストを長押し/選択してコピーしてください。'; });
        } else if (status) {
            status.textContent = '下のテキストを長押し/選択してコピーしてください。';
        }
    }

    function selectShareText() {
        const area = document.getElementById('share-textarea');
        if (!area) return;
        area.focus();
        area.select();
    }

    function closeShareTextModal() {
        const modal = document.getElementById('share-text-modal');
        if (modal) modal.style.display = 'none';
    }

    function fallbackCopy(t) {
        alert(t);
    }

    function _escapeHtml(s) {
        return String(s ?? '').replace(/[&<>"']/g, ch => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        }[ch]));
    }

    function _publicSortedPlayers() {
        const criteria = state.settings.rankCriteria || ['wins','streak','h2h','omw'];
        const byRank = (a, b) => {
            for (const c of criteria) {
                if (c === 'wins')   { const d = totalWins(b)-totalWins(a);           if (d) return d; }
                if (c === 'streak') { const d = totalMaxStreak(b)-totalMaxStreak(a); if (d) return d; }
                if (c === 'h2h')    { const d = getHeadToHead(a.id, b.id);           if (d) return -d; }
                if (c === 'omw')    { const d = compareOppoMetrics(a, b);            if (d) return d; }
            }
            return 0;
        };
        const students = state.participants.filter(p => p.type === 'student').sort(byRank);
        const adults = state.participants.filter(p => p.type === 'adult').sort(byRank);
        return [...students, ...adults];
    }

    function _publicRecord(p) {
        return `${totalWins(p)}勝${Math.max(0, totalMatches(p) - totalWins(p))}敗`;
    }

    function _publicCss() {
        return `:root{--ink:#152126;--muted:#65736f;--bg:#eef6f3;--paper:#fffdf7;--green:#08674f;--green-dark:#064f40;--green-soft:#e5f3ed;--line:#d7e6e0;--gold:#d9b45c;--red:#b3342b}*{box-sizing:border-box}body{margin:0;background:linear-gradient(180deg,#fff6dc 0%,#f5fbf8 34%,var(--bg) 100%);color:var(--ink);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;font-size:18px;line-height:1.65}.page{width:min(100%,940px);margin:0 auto;padding:16px 12px 44px}.hero,.notice,.panel,.player-card{background:var(--paper);border:1px solid var(--line);border-radius:12px;box-shadow:0 10px 28px rgba(21,33,38,.07)}.hero{position:relative;overflow:hidden;padding:26px 18px 24px;border:3px solid var(--gold);border-top:10px solid var(--red);background:linear-gradient(135deg,#fff9df 0%,#fffdf7 50%,#eaf6ef 100%)}.hero:before,.hero:after{content:"";position:absolute;top:-48px;width:120px;height:120px;border-radius:50%;background:rgba(217,180,92,.22)}.hero:before{left:-42px}.hero:after{right:-42px}.eyebrow{position:relative;margin:0 0 6px;color:var(--red);font-size:13px;font-weight:900;letter-spacing:.08em;text-transform:uppercase}h1,h2,h3,p{margin-top:0}h1{position:relative;margin-bottom:6px;font-size:clamp(36px,9vw,62px);line-height:1.05;color:#7b1f18;text-shadow:0 3px 0 #f4d777,0 7px 18px rgba(123,31,24,.18);font-weight:1000}h2{margin-bottom:12px;font-size:23px;line-height:1.25}.subtitle{position:relative;margin-bottom:16px;color:#6b4a08;font-weight:900}.summary{position:relative;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;margin:0}.summary div{padding:12px;border-radius:10px;background:var(--green-soft)}dt{color:var(--muted);font-size:12px;font-weight:900}dd{margin:2px 0 0;color:var(--green-dark);font-size:18px;font-weight:900}.notice{margin-top:14px;padding:14px 16px;background:#fff8e6;border-color:#ead8a0}.notice strong{display:block;color:#7a5c14;font-size:16px}.notice p{margin:3px 0 0;color:#5f4a16;font-size:15px}.panel{margin-top:16px;padding:16px}.tap-note{display:flex;align-items:center;justify-content:center;gap:10px;margin:-2px 0 14px;padding:14px 16px;border:3px solid var(--gold);border-radius:12px;background:linear-gradient(135deg,#7b1f18,#bf4234);color:#fff;font-size:clamp(16px,4.8vw,22px);font-weight:1000;text-align:center;box-shadow:0 10px 22px rgba(123,31,24,.22)}.tap-note:before{content:"☝";font-size:1.35em}.certificate{--frame:#c5a24a;--frame-dark:#9f7d23;position:relative;overflow:hidden;margin-top:16px;padding:54px 62px;border-radius:2px;background:#fffbe7;box-shadow:0 18px 42px rgba(123,77,13,.16);text-align:center}.certificate:before{content:"";position:absolute;inset:12px;pointer-events:none;background:radial-gradient(ellipse at center,var(--frame) 0 18%,transparent 19%) top left/26px 18px repeat-x,radial-gradient(ellipse at center,var(--frame) 0 18%,transparent 19%) bottom left/26px 18px repeat-x,radial-gradient(ellipse at center,var(--frame) 0 18%,transparent 19%) top left/18px 26px repeat-y,radial-gradient(ellipse at center,var(--frame) 0 18%,transparent 19%) top right/18px 26px repeat-y;opacity:.72}.certificate:after{content:"";position:absolute;inset:18px;pointer-events:none;background:linear-gradient(90deg,transparent 68px,rgba(197,162,74,.55) 68px,rgba(197,162,74,.55) calc(100% - 68px),transparent calc(100% - 68px)) top/100% 2px no-repeat,linear-gradient(90deg,transparent 68px,rgba(197,162,74,.55) 68px,rgba(197,162,74,.55) calc(100% - 68px),transparent calc(100% - 68px)) bottom/100% 2px no-repeat,linear-gradient(180deg,transparent 68px,rgba(197,162,74,.55) 68px,rgba(197,162,74,.55) calc(100% - 68px),transparent calc(100% - 68px)) left/2px 100% no-repeat,linear-gradient(180deg,transparent 68px,rgba(197,162,74,.55) 68px,rgba(197,162,74,.55) calc(100% - 68px),transparent calc(100% - 68px)) right/2px 100% no-repeat}.certificate-inner{position:relative;min-height:330px;padding:30px 20px 22px;background:rgba(255,251,231,.78);z-index:1}.certificate-corner{position:absolute;width:120px;height:120px;opacity:.82;background:radial-gradient(circle at 50% 50%,transparent 0 29px,var(--frame) 30px 32px,transparent 33px),radial-gradient(circle at 26px 26px,var(--frame) 0 5px,transparent 6px),radial-gradient(circle at 52px 24px,var(--frame) 0 4px,transparent 5px),radial-gradient(circle at 24px 52px,var(--frame) 0 4px,transparent 5px),conic-gradient(from 45deg at 50% 50%,transparent 0 14%,rgba(197,162,74,.55) 15% 20%,transparent 21% 29%,rgba(197,162,74,.55) 30% 35%,transparent 36%)}.certificate-corner.tl{top:8px;left:8px}.certificate-corner.tr{top:8px;right:8px;transform:scaleX(-1)}.certificate-corner.bl{bottom:8px;left:8px;transform:scaleY(-1)}.certificate-corner.br{bottom:8px;right:8px;transform:scale(-1)}.certificate-kicker{position:relative;margin-bottom:8px;color:#92701f;font-size:14px;font-weight:1000;letter-spacing:.22em}.certificate-title{position:relative;margin:0 auto 20px;width:max-content;max-width:100%;padding:0 26px 4px;color:#4f120d;font-size:clamp(38px,10vw,66px);font-family:Georgia,"Times New Roman","Yu Mincho","Hiragino Mincho ProN",serif;font-weight:900;line-height:1.12;letter-spacing:.16em;border-bottom:4px double rgba(159,125,35,.65)}.certificate-name{position:relative;margin:18px auto 24px;padding:10px 58px 10px 18px;width:min(100%,560px);color:#111;font-size:clamp(32px,9vw,56px);font-weight:1000;line-height:1.12;border-bottom:2px solid rgba(159,125,35,.75)}.certificate-name:after{content:"殿";position:absolute;right:8px;bottom:11px;color:#3f300d;font-size:clamp(18px,5vw,28px);font-family:"Yu Mincho","Hiragino Mincho ProN",serif;font-weight:900}.certificate-rule{position:relative;width:min(70%,430px);height:18px;margin:0 auto 20px;background:radial-gradient(circle,var(--frame) 0 4px,transparent 5px) center/18px 18px repeat-x}.certificate-rule:before,.certificate-rule:after{content:"";position:absolute;top:8px;width:42%;height:1px;background:rgba(159,125,35,.7)}.certificate-rule:before{left:0}.certificate-rule:after{right:0}.certificate-text{position:relative;margin:0 auto;max-width:650px;color:#3f300d;font-size:clamp(16px,4vw,20px);font-weight:800;line-height:2.08;letter-spacing:.04em}.certificate-seal{display:none}.certificate-meta{position:relative;display:flex;justify-content:space-between;gap:18px;align-items:flex-end;margin:30px auto 0;max-width:640px;color:#4f3a0a;font-size:15px;font-weight:900}.certificate-sign{min-width:190px;padding-top:8px;border-top:1px solid rgba(79,58,10,.65);text-align:center}.table-note{margin:-4px 0 10px;color:var(--muted);font-size:13px;font-weight:800}.table-wrap,.opponent-table-wrap{overflow-x:auto;border:1px solid var(--line);border-radius:10px;background:var(--green)}table{width:100%;min-width:560px;border-collapse:collapse}th,td{padding:12px 10px;border-bottom:1px solid rgba(255,255,255,.28);border-right:1px solid rgba(255,255,255,.32);color:#f7fffb;text-align:center;white-space:nowrap}th:last-child,td:last-child{border-right:0}th{background:var(--green-dark);color:#fff;font-size:14px;font-weight:900}.name-cell{min-width:150px;text-align:left;font-weight:900}.name-cell a{color:inherit;text-decoration:underline;text-decoration-thickness:2px;text-underline-offset:3px}.rank-cell{color:#f3d86a;font-weight:900}.first-place td{background:#efe7cf;color:#16211f;font-weight:900}.player-list{display:grid;gap:10px}.mini,.metrics{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin-top:8px}.mini span,.metrics div{padding:10px;border-radius:8px;background:var(--green-soft);color:var(--muted);font-size:12px;font-weight:900}.mini b,.metrics b{display:block;color:var(--green-dark);font-size:20px;line-height:1.2}.player-card{padding:15px}.player-head{display:flex;justify-content:space-between;gap:12px;align-items:flex-start;margin-bottom:10px}.player-head .rank{color:var(--green);font-size:15px;font-weight:900}.player-head .name{font-size:22px;font-weight:900}.player-head .record{color:var(--green-dark);font-weight:900;text-align:right}.opponent-table-wrap{background:#fff}.opponent-table{min-width:520px;background:#fff}.opponent-table th,.opponent-table td{border-bottom:1px solid var(--line);border-right:1px solid var(--line);color:var(--ink);background:#fff;font-size:14px}.opponent-table th{background:var(--green-soft);color:var(--green-dark)}.opponent-table td:first-child{text-align:left;font-weight:900}.opponent-note{margin:8px 0 0;color:var(--muted);font-size:14px}.footer{margin-top:18px;color:var(--muted);font-size:13px;text-align:center}.back-link{display:inline-block;margin-bottom:12px;color:var(--green);font-weight:900}@media(max-width:640px){body{font-size:17px}.summary{grid-template-columns:1fr}.mini,.metrics{grid-template-columns:1fr 1fr}.player-head{display:block}.player-head .record{text-align:left;margin-top:4px}.certificate{padding:42px 34px}.certificate-inner{min-height:330px;padding:28px 12px 26px}.certificate-corner{width:82px;height:82px}.certificate-title{letter-spacing:.1em}.certificate-name{padding-right:48px}.certificate-meta{display:block;text-align:left}.certificate-sign{width:190px;margin:14px 0 0 auto}}`;
    }

    function _awardCertificateCss() {
        return `.adult-public-row td{background:rgba(255,255,255,.12);color:#dcebe6}.adult-public-row .rank-cell{color:#d8c68a}.award-cert{--award-gold:#caa64a;--award-gold-dark:#8f6d1c;--award-ink:#3b2607;position:relative;isolation:isolate;overflow:hidden;width:100%;aspect-ratio:16/9;margin-top:16px;padding:clamp(28px,5vw,54px);border-radius:4px;background:radial-gradient(circle at 50% 46%,rgba(255,255,255,.72) 0 24%,rgba(255,251,225,.92) 55%,#fff6cf 100%);box-shadow:0 20px 46px rgba(91,65,12,.18),inset 0 0 0 1px rgba(202,166,74,.5);color:var(--award-ink);text-align:center}.award-cert:before,.award-cert:after,.award-card,.award-spark,.award-corner{pointer-events:none}.award-cert:before{content:"";position:absolute;inset:10px;border:1px solid rgba(143,109,28,.8);box-shadow:inset 0 0 0 5px rgba(202,166,74,.16),inset 0 0 0 9px rgba(143,109,28,.34),inset 0 0 0 13px rgba(202,166,74,.12);z-index:-1}.award-cert:after{content:"";position:absolute;inset:25px;border:1px solid rgba(202,166,74,.58);background:linear-gradient(90deg,transparent 9%,rgba(202,166,74,.45) 9% 91%,transparent 91%) top/100% 2px no-repeat,linear-gradient(90deg,transparent 9%,rgba(202,166,74,.45) 9% 91%,transparent 91%) bottom/100% 2px no-repeat,linear-gradient(180deg,transparent 14%,rgba(202,166,74,.45) 14% 86%,transparent 86%) left/2px 100% no-repeat,linear-gradient(180deg,transparent 14%,rgba(202,166,74,.45) 14% 86%,transparent 86%) right/2px 100% no-repeat;z-index:-1}.award-content{position:relative;z-index:2;height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:clamp(8px,2vw,18px)}.award-emblem{width:clamp(92px,16vw,144px);height:auto;margin-bottom:clamp(2px,.8vw,8px);color:var(--award-gold);filter:drop-shadow(0 2px 0 rgba(255,255,255,.7))}.award-title{font-family:Georgia,"Times New Roman","Yu Mincho","Hiragino Mincho ProN",serif;font-size:clamp(32px,6.4vw,66px);font-weight:900;line-height:1.08;letter-spacing:.18em;color:#2e1d05;text-shadow:0 2px 0 rgba(255,255,255,.85);margin-bottom:clamp(8px,1.4vw,16px)}.award-name{font-size:clamp(22px,4.6vw,46px);font-weight:1000;line-height:1.15;color:#111;margin-bottom:clamp(4px,1vw,10px);padding:0 clamp(14px,3vw,34px) 6px;border-bottom:2px solid rgba(143,109,28,.55);max-width:86%;word-break:keep-all}.award-name span{font-size:.58em;font-family:"Yu Mincho","Hiragino Mincho ProN",serif;color:#3f300d}.award-event{font-size:clamp(14px,2.4vw,22px);font-weight:900;color:#6e5317;letter-spacing:.06em;margin-bottom:clamp(4px,.9vw,8px)}.award-rank{font-size:clamp(42px,9vw,86px);font-weight:1000;line-height:1;background:linear-gradient(180deg,#fff3a1 0%,#d8aa2e 38%,#8e6716 76%,#fff0a5 100%);-webkit-background-clip:text;background-clip:text;color:transparent;text-shadow:0 2px 0 rgba(70,45,0,.18),0 7px 18px rgba(177,126,18,.22);margin-bottom:clamp(8px,1.4vw,14px)}.award-body{margin:0;color:#3d2b0a;font-size:clamp(13px,2.05vw,20px);font-weight:800;line-height:1.9;letter-spacing:.03em;text-align:center}.award-footer{display:flex;justify-content:center;gap:clamp(20px,7vw,72px);align-items:flex-end;margin-top:clamp(12px,2vw,22px);color:#4b360c;font-size:clamp(12px,1.8vw,16px);font-weight:900}.award-footer div:last-child{padding-top:5px;border-top:1px solid rgba(75,54,12,.55);min-width:clamp(140px,22vw,220px)}.award-card{position:absolute;width:clamp(64px,13vw,126px);aspect-ratio:5/7;border:2px solid rgba(202,166,74,.42);border-radius:8px;background:linear-gradient(135deg,rgba(255,255,255,.22),rgba(202,166,74,.1)),linear-gradient(45deg,transparent 44%,rgba(202,166,74,.22) 45% 55%,transparent 56%);box-shadow:inset 0 0 0 8px rgba(255,255,255,.22);opacity:.34;z-index:0}.award-card-left{left:9%;top:32%;transform:rotate(-17deg)}.award-card-right{right:9%;top:32%;transform:rotate(17deg)}.award-spark{position:absolute;color:rgba(202,166,74,.75);font-size:clamp(16px,3vw,28px);z-index:1}.award-spark-1{left:24%;top:20%}.award-spark-2{right:25%;top:24%}.award-spark-3{right:18%;bottom:23%}.award-corner{position:absolute;width:clamp(72px,14vw,136px);height:clamp(72px,14vw,136px);z-index:1;opacity:.82;background:radial-gradient(circle at 50% 50%,transparent 0 28%,rgba(202,166,74,.7) 29% 31%,transparent 32%),radial-gradient(circle at 26% 26%,rgba(202,166,74,.85) 0 4%,transparent 5%),radial-gradient(circle at 42% 23%,rgba(202,166,74,.7) 0 3.2%,transparent 4%),radial-gradient(circle at 23% 42%,rgba(202,166,74,.7) 0 3.2%,transparent 4%),conic-gradient(from 45deg at 50% 50%,transparent 0 12%,rgba(202,166,74,.32) 13% 18%,transparent 19% 28%,rgba(202,166,74,.32) 29% 34%,transparent 35%)}.award-corner-tl{left:13px;top:13px}.award-corner-tr{right:13px;top:13px;transform:scaleX(-1)}.award-corner-bl{left:13px;bottom:13px;transform:scaleY(-1)}.award-corner-br{right:13px;bottom:13px;transform:scale(-1)}.award-empty{aspect-ratio:16/9}@media(max-width:640px){.award-cert{padding:30px 18px}.award-cert:before{inset:7px}.award-cert:after{inset:14px}.award-content{padding:4px}.award-emblem{width:78px;margin-bottom:0}.award-title{font-size:clamp(30px,8.8vw,44px);margin-bottom:6px}.award-name{font-size:clamp(22px,7vw,34px);max-width:78%;margin-bottom:4px}.award-event{font-size:clamp(12px,3.6vw,16px)}.award-rank{font-size:clamp(40px,13vw,58px);margin-bottom:5px}.award-body{font-size:clamp(11px,3.25vw,14px);line-height:1.65}.award-footer{display:block;margin-top:8px;font-size:11px}.award-footer div:last-child{margin:6px auto 0}.award-card{width:54px}.award-card-left{left:5%;top:38%}.award-card-right{right:5%;top:38%}.award-corner{width:58px;height:58px}.award-spark{font-size:16px}}`;
    }

    function _awardSimpleFrameCss() {
        return `.opponent-table{min-width:420px}.award-cert{overflow:hidden;margin-top:16px;padding:22px 16px;border:4px double #d9b45c;border-radius:12px;background:linear-gradient(135deg,#fffef7 0%,#fff5cf 52%,#fffdf7 100%);box-shadow:0 16px 34px rgba(123,77,13,.16);aspect-ratio:auto;min-height:420px}.award-cert:before{content:"1";position:absolute;inset:auto 14px auto auto;top:6px;border:0;box-shadow:none;background:none;color:rgba(217,180,92,.18);font-size:118px;font-weight:1000;line-height:1;z-index:0}.award-cert:after{display:none}.award-card,.award-corner,.award-spark{display:none}.award-content{min-height:376px;height:auto;padding:18px 18px 12px;background:transparent}.award-emblem{width:96px}.award-title{margin-bottom:10px}.award-name{margin-top:8px}.award-rank{margin:6px 0 10px}@media(max-width:640px){.award-cert{padding:18px 12px;min-height:400px}.award-content{min-height:360px}.award-emblem{width:78px}.award-title{margin-bottom:6px}}`;
    }

    function _publicLayout(title, body) {
        return `<!DOCTYPE html><html lang="ja"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>${_escapeHtml(title)}</title><style>${_publicCss()}</style><style>${_awardCertificateCss()}</style><style>${_awardSimpleFrameCss()}</style></head><body>${body}</body></html>`;
    }

    function _playerFileName(index) {
        return `players/player-${String(index + 1).padStart(3, '0')}.html`;
    }

    function _publicOpponentRows(p) {
        const b = getOppoBreakdown(p);
        return b.opponents.map(o => {
            return `<tr><td>${_escapeHtml(o.name)}</td><td>${o.resultMark}</td><td>${o.wins}勝${o.losses}敗</td></tr>`;
        }).join('') ||
            '<tr><td colspan="3">対象なし</td></tr>';
    }

    function buildNetlifyIndexHtml(players) {
        const title = state.settings.postTitle || 'ガンスリンガー順位結果発表';
        const date = new Date().toLocaleDateString('ja-JP');
        const winner = players[0];
        const eventNumber = state.currentTournament || 1;
        const eventName = state.settings.awardEventName || `第${eventNumber}回 ガンスリンガー大会`;
        const organizerName = state.settings.awardOrganizerName || '大会運営';
        const awardText = '優勝';
        const certificate = winner ? `<section class="award-cert" aria-label="${_escapeHtml(awardText)} 表彰状">
            <span class="award-card award-card-left"></span>
            <span class="award-card award-card-right"></span>
            <span class="award-spark award-spark-1">✦</span>
            <span class="award-spark award-spark-2">✧</span>
            <span class="award-spark award-spark-3">✦</span>
            <span class="award-corner award-corner-tl"></span>
            <span class="award-corner award-corner-tr"></span>
            <span class="award-corner award-corner-bl"></span>
            <span class="award-corner award-corner-br"></span>
            <div class="award-content">
                <svg class="award-emblem" viewBox="0 0 240 92" aria-hidden="true">
                    <g class="award-laurel" fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round">
                        <path d="M78 65C48 60 28 42 18 20" />
                        <path d="M162 65c30-5 50-23 60-45" />
                    </g>
                    <g class="award-leaves" fill="currentColor">
                        <ellipse cx="32" cy="35" rx="5" ry="12" transform="rotate(-45 32 35)" />
                        <ellipse cx="45" cy="48" rx="5" ry="12" transform="rotate(-55 45 48)" />
                        <ellipse cx="61" cy="57" rx="5" ry="12" transform="rotate(-68 61 57)" />
                        <ellipse cx="208" cy="35" rx="5" ry="12" transform="rotate(45 208 35)" />
                        <ellipse cx="195" cy="48" rx="5" ry="12" transform="rotate(55 195 48)" />
                        <ellipse cx="179" cy="57" rx="5" ry="12" transform="rotate(68 179 57)" />
                    </g>
                    <g class="award-trophy" fill="currentColor">
                        <path d="M101 18h38v12c0 17-8 29-19 31-11-2-19-14-19-31V18Z" />
                        <path d="M96 24H78c1 16 9 26 24 29v-9c-7-2-12-7-14-13h8v-7Zm48 0h18c-1 16-9 26-24 29v-9c7-2 12-7 14-13h-8v-7Z" />
                        <path d="M114 60h12v13h18v8H96v-8h18V60Z" />
                    </g>
                </svg>
                <div class="award-title">表彰状</div>
                <div class="award-name">${_escapeHtml(winner.name)} <span>様</span></div>
                <div class="award-event">${_escapeHtml(eventName)}</div>
                <div class="award-rank">${_escapeHtml(awardText)}</div>
                <p class="award-body">あなたは本大会において優秀な成績を収められました<br>よってその栄誉をたたえ　ここに表彰いたします</p>
                <div class="award-footer">
                    <div>${_escapeHtml(date)}</div>
                    <div>${_escapeHtml(organizerName)}</div>
                </div>
            </div>
        </section>` : `<section class="award-cert award-empty"><div class="award-content"><div class="award-title">表彰状</div><p class="award-body">参加者がいません</p></div></section>`;
        let studentRank = 0;
        const rows = players.map((p, i) => {
            const rankLabel = p.type === 'adult' ? '大人' : String(++studentRank);
            return `<tr class="${i === 0 ? 'first-place' : ''} ${p.type === 'adult' ? 'adult-public-row' : ''}">
            <td class="rank-cell">${rankLabel}</td>
            <td class="name-cell"><a href="${_playerFileName(i)}">${_escapeHtml(p.name)}</a></td>
            <td>${_publicRecord(p)}</td>
                <td>${totalMaxStreak(p)}</td>
            <td>${Math.round(calcOMW(p) * 100)}%</td>
        </tr>`;
        }).join('');
        const body = `<main class="page">
            <header class="hero">
                <p class="eyebrow">Gunslinger Results</p>
                <h1>${_escapeHtml(title)}</h1>
                <p class="subtitle">大会結果</p>
                <dl class="summary">
                    <div><dt>開催日</dt><dd>${_escapeHtml(date)}</dd></div>
                    <div><dt>参加人数</dt><dd>${players.length}人</dd></div>
                    <div><dt>大会形式</dt><dd>ガンスリンガー</dd></div>
                </dl>
            </header>
            <section class="notice"><strong>順位について</strong><p>ガンスリンガー形式のため、参加タイミングや休憩により対戦数に差が出ます。勝敗、連勝、直接対決、オポを参考に順位を決めています。</p></section>
            ${certificate}
            <section class="panel"><h2>ランキング</h2><p class="tap-note">名前をタップすると個別戦績ページが開きます</p><p class="table-note">表は横にスクロールできます。</p><div class="table-wrap"><table><thead><tr><th>順位</th><th>プレイヤー名</th><th>勝敗</th><th>最大連勝</th><th>オポ</th></tr></thead><tbody>${rows}</tbody></table></div></section>
            <p class="footer">このページには、公開用の表示名と大会結果のみを掲載しています。</p>
        </main>`;
        return _publicLayout(title, body);
    }

    function buildNetlifyPlayerHtml(p, rank) {
        const title = state.settings.postTitle || 'ガンスリンガー順位結果発表';
        const b = getOppoBreakdown(p);
        const defeated = b.defeatedOpponents.map(o => `${_escapeHtml(o.name)} ${o.wins}勝`).join(' / ') || '対象なし';
        const body = `<main class="page">
            <a class="back-link" href="../index.html">← ランキングへ戻る</a>
            <article class="player-card">
                <div class="player-head">
                    <div><div class="rank">${rank}位</div><div class="name">${_escapeHtml(p.name)}</div></div>
                    <div class="record">${_publicRecord(p)}（最大${totalMaxStreak(p)}連勝）</div>
                </div>
                <div class="metrics">
                    <div><span>累計得点</span><b>${totalPoints(p)}</b></div>
                    <div><span>OMW%</span><b>${Math.round(b.omw * 100)}%</b></div>
                    <div><span>勝手累点</span><b>${b.defeatedOppWinCount}</b></div>
                    <div><span>平均OMW%</span><b>${Math.round(b.averageOmw * 1000) / 10}%</b></div>
                </div>
                <h2>対戦相手</h2>
                <div class="opponent-table-wrap"><table class="opponent-table"><thead><tr><th>対戦相手</th><th>勝敗</th><th>最終成績</th></tr></thead><tbody>${_publicOpponentRows(p)}</tbody></table></div>
                <p class="opponent-note">勝手累点の対象: ${defeated}</p>
            </article>
            <p class="footer">${_escapeHtml(title)}</p>
        </main>`;
        return _publicLayout(`${p.name} - ${title}`, body);
    }

    function _crc32(bytes) {
        let table = _crc32.table;
        if (!table) {
            table = _crc32.table = new Uint32Array(256);
            for (let i = 0; i < 256; i++) {
                let c = i;
                for (let j = 0; j < 8; j++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
                table[i] = c >>> 0;
            }
        }
        let crc = 0xFFFFFFFF;
        for (let i = 0; i < bytes.length; i++) crc = table[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
        return (crc ^ 0xFFFFFFFF) >>> 0;
    }

    function _u16(n) { return [n & 255, (n >>> 8) & 255]; }
    function _u32(n) { return [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255]; }

    function _dosDateTime(date = new Date()) {
        const time = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
        const day = (date.getFullYear() - 1980) << 9 | ((date.getMonth() + 1) << 5) | date.getDate();
        return { time, day };
    }

    function _concatBytes(parts) {
        const len = parts.reduce((sum, p) => sum + p.length, 0);
        const out = new Uint8Array(len);
        let offset = 0;
        parts.forEach(p => { out.set(p, offset); offset += p.length; });
        return out;
    }

    function createZipBlob(files) {
        const enc = new TextEncoder();
        const localParts = [];
        const centralParts = [];
        let offset = 0;
        const dt = _dosDateTime();
        files.forEach(file => {
            const nameBytes = enc.encode(file.name.replace(/\\/g, '/'));
            const data = enc.encode(file.content);
            const crc = _crc32(data);
            const local = new Uint8Array([
                ..._u32(0x04034b50), ..._u16(20), ..._u16(0x0800), ..._u16(0),
                ..._u16(dt.time), ..._u16(dt.day), ..._u32(crc), ..._u32(data.length), ..._u32(data.length),
                ..._u16(nameBytes.length), ..._u16(0)
            ]);
            localParts.push(local, nameBytes, data);
            const central = new Uint8Array([
                ..._u32(0x02014b50), ..._u16(20), ..._u16(20), ..._u16(0x0800), ..._u16(0),
                ..._u16(dt.time), ..._u16(dt.day), ..._u32(crc), ..._u32(data.length), ..._u32(data.length),
                ..._u16(nameBytes.length), ..._u16(0), ..._u16(0), ..._u16(0), ..._u16(0), ..._u32(0), ..._u32(offset)
            ]);
            centralParts.push(central, nameBytes);
            offset += local.length + nameBytes.length + data.length;
        });
        const centralSize = centralParts.reduce((sum, p) => sum + p.length, 0);
        const end = new Uint8Array([
            ..._u32(0x06054b50), ..._u16(0), ..._u16(0), ..._u16(files.length), ..._u16(files.length),
            ..._u32(centralSize), ..._u32(offset), ..._u16(0)
        ]);
        return new Blob([_concatBytes([...localParts, ...centralParts, end])], { type: 'application/zip' });
    }

    function _dateStamp() {
        const d = new Date();
        return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
    }

    function _safeFilePart(value, fallback) {
        const cleaned = normalizeDisplayText(value || '')
            .replace(/[\\/:*?"<>|]/g, '_')
            .replace(/\s+/g, '_')
            .replace(/_+/g, '_')
            .replace(/^_+|_+$/g, '');
        return (cleaned || fallback).slice(0, 48);
    }

    function _netlifyZipFileName() {
        const event = _safeFilePart(
            state.settings.awardEventName || state.settings.postTitle || `第${state.currentTournament || 1}回`,
            'result'
        );
        return `gunslinger-result_第${state.currentTournament || 1}回_${_dateStamp()}_${event}.zip`;
    }

    function _netlifyReadme(zipName) {
        return [
            'ガンスリンガー結果公開用ファイル',
            '',
            `ZIP名: ${zipName}`,
            '',
            '使い方:',
            '1. https://app.netlify.com/drop を開く',
            '2. このZIPファイルをアップロードする',
            '3. Netlifyが発行したURLを開いて表示確認する',
            '4. 問題なければ、そのURLを投稿文や案内に貼る',
            '',
            '注意:',
            '- 公開ページには表示名、順位、勝敗、オポ詳細が含まれます。',
            '- バックアップJSON、家族タグ、内部メモは含めていません。',
            '- 公開前にプレイヤー名が公開してよい表示名になっていることを確認してください。'
        ].join('\n');
    }

    function renderNetlifyPublishPanel() {
        const panel = document.getElementById('netlify-publish-panel');
        if (!panel) return;
        const zipName = state.settings.lastNetlifyZipName || '';
        const publicUrl = state.settings.publicResultUrl || '';
        if (!zipName && !publicUrl) {
            panel.style.display = 'none';
            panel.innerHTML = '';
            return;
        }
        panel.style.display = 'block';
        panel.innerHTML = `
            <div style="font-size:13px;font-weight:900;color:#66716f;margin-bottom:10px;">🌐 Netlify公開の次の手順</div>
            <ol style="margin:0 0 12px 20px;padding:0;color:#43514f;font-size:13px;line-height:1.7;">
                <li>ダウンロード済みZIPを確認: <b style="word-break:break-all;color:var(--dark);">${_escapeHtml(zipName || '未作成')}</b></li>
                <li>Netlify Dropを開いて、このZIPをアップロードします。</li>
                <li>発行された公開URLを下に貼ると、投稿用コピーにもURLが入ります。</li>
            </ol>
            <a class="btn btn-dark" href="https://app.netlify.com/drop" target="_blank" rel="noopener noreferrer" style="text-decoration:none;margin-bottom:10px;">Netlify Dropを開く</a>
            <label style="display:block;font-size:12px;font-weight:900;color:#66716f;margin:2px 0 6px;">公開URL</label>
            <input id="public-result-url-input" type="url" inputmode="url" placeholder="https://xxxx.netlify.app"
                value="${_escapeHtml(publicUrl)}" onchange="savePublicResultUrl()" onblur="savePublicResultUrl()"
                style="width:100%;padding:12px;border-radius:8px;border:2px solid #ddd;font-size:15px;">
            <button class="btn btn-success" style="margin-top:10px;font-size:15px;padding:12px;" onclick="copyRank()">URL入り投稿文をコピー</button>
            <div style="font-size:11px;color:#9aa7a3;margin-top:8px;line-height:1.6;">URLを貼る前は、通常の順位投稿文だけをコピーします。</div>`;
    }

    function downloadNetlifyZip() {
        savePostTitle();
        saveAwardMeta();
        const players = _publicSortedPlayers();
        if (players.length === 0) return alert('公開用ZIPを作成するには参加者が必要です。');
        if (!confirm('公開用ZIPを作成します。\n\n表示名・勝敗・オポ詳細が公開ページに含まれます。フルネームや個人情報を登録していないか確認してください。')) return;
        const files = [{ name: 'index.html', content: buildNetlifyIndexHtml(players) }];
        let studentRank = 0;
        players.forEach((p, i) => {
            const rankLabel = p.type === 'adult' ? '大人' : ++studentRank;
            files.push({ name: _playerFileName(i), content: buildNetlifyPlayerHtml(p, rankLabel) });
        });
        const zipName = _netlifyZipFileName();
        files.push({ name: 'README.txt', content: _netlifyReadme(zipName) });
        const blob = createZipBlob(files);
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = zipName;
        a.click();
        URL.revokeObjectURL(a.href);
        state.settings.lastNetlifyZipName = zipName;
        save();
        renderNetlifyPublishPanel();
        alert(`Netlify用ZIPを作成しました。\n\n保存されたファイル:\n${zipName}\n\n次に、結果・順位タブの「Netlify Dropを開く」からこのZIPをアップロードしてください。`);
    }

    function buildBackupData() {
        savePostTitle();
        saveAwardMeta();
        return {
            app: 'gunslinger-manager',
            backupVersion: 1,
            createdAt: new Date().toISOString(),
            storageVersion: state.storageVersion || 91,
            participants: state.participants || [],
            matches: state.matches || [],
            history: state.history || [],
            settings: state.settings || {},
            uiState: {
                regTag: state.uiState?.regTag || null,
                selectedIds: state.uiState?.selectedIds || [],
                rankTab: 'current'
            },
            tournaments: state.tournaments || [],
            currentTournament: state.currentTournament || 1
        };
    }

    function _backupFileName() {
        const title = (state.settings.postTitle || 'gunslinger').replace(/[\\/:*?"<>|]/g, '_');
        const d = new Date();
        const ymd = `${d.getFullYear()}${String(d.getMonth()+1).padStart(2,'0')}${String(d.getDate()).padStart(2,'0')}`;
        return `${title}_backup_${ymd}.json`;
    }

    function downloadBackupJson() {
        const data = buildBackupData();
        const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = _backupFileName();
        a.click();
        URL.revokeObjectURL(a.href);
        alert('大会データを書き出しました。このJSONをPCへ移せば、同じ状態を復元できます。');
    }

    function _normalizeRestoredState(data) {
        if (!data || data.app !== 'gunslinger-manager') throw new Error('ガンスリンガーのバックアップではありません。');
        if (!Array.isArray(data.participants) || !Array.isArray(data.history) || !Array.isArray(data.matches)) {
            throw new Error('バックアップの形式が正しくありません。');
        }
        const participants = data.participants.map(p => normalizePlayerRecord(Object.assign({}, p)));
        const tournaments = (Array.isArray(data.tournaments) ? data.tournaments : []).map(t => Object.assign({}, t, {
            results: Array.isArray(t.results) ? t.results.map(r => Object.assign({}, r, {
                name: normalizeDisplayText(r.name)
            })) : []
        }));
        const settings = Object.assign({
            targetMatches: 0,
            tagCount: 6,
            finalThresh: 4,
            rankTarget: 'student',
            rankCriteria: ['wins','streak','h2h','omw'],
            allowRematch: false,
            awardEventName: '',
            awardOrganizerName: '',
            winDiffWeight: 800000,
            mixedTypePenalty: 200000
        }, data.settings || {});
        settings.eventName = settings.eventName ? normalizeDisplayText(settings.eventName) : '';
        settings.postTitle = settings.postTitle ? normalizeDisplayText(settings.postTitle) : '';
        settings.awardEventName = settings.awardEventName ? normalizeDisplayText(settings.awardEventName) : '';
        settings.awardOrganizerName = settings.awardOrganizerName ? normalizeDisplayText(settings.awardOrganizerName) : '';
        settings.publicResultUrl = settings.publicResultUrl ? normalizeDisplayText(settings.publicResultUrl) : '';
        settings.lastNetlifyZipName = settings.lastNetlifyZipName ? normalizeDisplayText(settings.lastNetlifyZipName) : '';
        settings.defaultFamilyTag = settings.defaultFamilyTag ? normalizeDisplayText(settings.defaultFamilyTag) : null;
        settings.tableNames = Array.isArray(settings.tableNames)
            ? settings.tableNames.map(normalizeDisplayText).filter(Boolean)
            : [];
        return {
            participants,
            matches: data.matches,
            history: data.history,
            storageVersion: data.storageVersion || 91,
            tournaments,
            currentTournament: data.currentTournament || 1,
            settings,
            uiState: Object.assign({
                regTag: null,
                editTag: null,
                editId: null,
                callId: null,
                selectedIds: [],
                rankTab: 'current'
            }, data.uiState || {})
        };
    }

    function applyBackupData(data) {
        const restored = _normalizeRestoredState(data);
        if (!confirm('現在のこの端末の大会データを、読み込んだバックアップで上書きします。よろしいですか？')) return;
        state = restored;
        recalcStats();
        save();
        buildTagSelectors();
        renderAll();
        syncSettingsUI();
        alert('大会データを復元しました');
    }

    function restoreBackupJson(e) {
        const file = e.target.files && e.target.files[0];
        e.target.value = '';
        if (!file) return;
        const reader = new FileReader();
        reader.onload = ev => {
            try {
                applyBackupData(JSON.parse(ev.target.result));
            } catch (err) {
                alert('読み込みに失敗しました: ' + err.message);
            }
        };
        reader.readAsText(file);
    }

    function copyBackupText() {
        const text = JSON.stringify(buildBackupData());
        const area = document.getElementById('backup-textarea');
        if (area) area.value = text;
        if (navigator.clipboard) {
            navigator.clipboard.writeText(text).then(() => alert('バックアップ文字列をコピーしました'));
        } else {
            alert('バックアップ文字列を表示しました。テキスト欄からコピーしてください。');
        }
    }

    function restoreBackupText() {
        const area = document.getElementById('backup-textarea');
        const text = area ? area.value.trim() : '';
        if (!text) return alert('バックアップ文字列を貼り付けてください。');
        try {
            applyBackupData(JSON.parse(text));
        } catch (err) {
            alert('読み込みに失敗しました: ' + err.message);
        }
    }

    function resetCurrentEvent() {
        if (state.matches.length > 0) {
            alert('対戦中の試合があります。全て結果入力してから実行してください。');
            return;
        }
        if (!confirm('今回の参加者・対戦結果・順位をクリアして、次の大会を始めますか？')) return;
        state.participants = [];
        state.matches = [];
        state.history = [];
        state.uiState.selectedIds = [];
        state.uiState.rankTab = 'current';
        state.settings.postTitle = '';
        state.settings.awardEventName = '';
        state.settings.publicResultUrl = '';
        state.settings.lastNetlifyZipName = '';
        save();
        renderAll();
        showView('view-settings');
        alert('次の大会を始められる状態にしました');
    }

    function resetData() {
        const input = prompt('全データを消去します。\n本当によろしいですか？\n\n「リセット」と入力してください。');
        if (input === 'リセット') {
            // この統合版の午後データだけを削除する。既存版の保存データには触れない。
            localStorage.removeItem(STORAGE_KEY);
            location.reload();
        } else if (input !== null) {
            alert('テキストが一致しないためキャンセルしました。');
        }
    }

    Object.assign(window, {
        addPlayer,
        addTag,
        cancelActive,
        clearManualSelection,
        closeEdit,
        closePlayerDetail,
        closeShareTextModal,
        commitEdit,
        copyBackupText,
        copyPlayerDetail,
        copyRank,
        deletePlayer,
        downloadBackupJson,
        downloadCsv,
        downloadNetlifyZip,
        drawMatch,
        executeManualMatch,
        finishMatch,
        handleCsv,
        openEdit,
        openSwissMode,
        openPlayerDetail,
        refreshProposals,
        resetAdvancedSettings,
        resetCurrentEvent,
        resetData,
        restoreBackupJson,
        restoreBackupText,
        saveAdvancedSettings,
        saveAwardMeta,
        saveDisplaySettings,
        saveEventName,
        saveMatchingSettings,
        savePostTitle,
        savePublicResultUrl,
        selectShareText,
        setAdultPenaltyPreset,
        setEditType,
        setFinalThresh,
        setRankTarget,
        setRematch,
        showView,
        startBatchMatches,
        startFinalMatch,
        startSingleMatch,
        syncTableGuidanceInput,
        toggleAdvancedMatching,
        togglePlayerStatus,
        toggleR,
        toggleRankCriteria,
        toggleSelect,
        undoH
    });

    window.onload = () => { load(); };

if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
        navigator.serviceWorker.register('./service-worker.js').catch(() => {
            // Offline support is optional; the app still works online if registration fails.
        });
    });
}

