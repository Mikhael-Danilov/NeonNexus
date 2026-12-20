// MUSIC ENGINE v4 (Situation-aware chiptune + CC0 screen loops)
// ============================================
// Scenes (v4, opt-in): horizontal re-sequencing on top of the intensity layers.
// The harmony itself follows the run — 'intro' (bright relative-major opening,
// until the run first escalates or after 2 passes), 'battle' (the form below),
// 'critical' (dark re-harmonisation while intensity is 4, held through the
// cool-down so it can't flip on every poll) and the boss stomp. Section changes
// land on bar lines behind the same snare fill as an up-shift; boss entries cut
// in immediately. ?music=v4 enables all of it (default is the v3 single form);
// ?scene=intro,critical narrows it to the listed sections.
// Gameplay: generative 8-bar chiptune. Harmony runs an A/B form
// (A: Am–F–C–G, B: Am–G–F–E) or a boss "stomp" (Am–F–G–E, 2 bars each) while a
// dreadnought lives; a square lead plays written melodies on top of the arp.
// Intensity 1..4 gates layers and ramps the tempo; changes land on bar lines
// (boss entries cut in immediately). All note data is precomputed so the
// 16th-note callback does array lookups only (mobile node budget ≈ 15).
// Arrangement (v3): a snare roll fills the beat before an up-shift and the
// downbeat it lands on is accented; alternate passes answer the first half
// with the lead out and the arp mirrored, so the form reads as 16 bars.
// ?music=v2 keeps the plain v2 arrangement for A/B.
// Screens: two bundled CC0 loops (menu, game-over) played via <audio> elements —
// the WebView loads page assets over file:// where fetch() is blocked, so
// Tone.Player/XHR can't be used. Disable with ?ccmusic=0 to A/B against the
// legacy defeat ambience. They follow the sound toggle (audio.js SFX.setMuted)
// and fall silent while the page is hidden, like the synth engine.
// Tracks: Juhani Junkala "5 Chiptunes (Action)" — CC0, no attribution required
// (opengameart.org/content/5-chiptunes-action); credit kept here as courtesy.
const Music = (function () {
    let ready = false;        // synth graph built (needs Tone + running context)
    let started = false;      // transport running
    let mode = 'idle';        // 'idle' | 'play' | 'defeat'
    let intensity = 0;        // currently applied level 1..4
    let pendingTarget = 0, pendingCount = 0;
    let pendingLevel = 0;     // confirmed level, applied on the next bar line
    let bossActive = false;   // dreadnought on field → boss stomp harmony
    let lastBoss = false;     // boss flag seen on the previous step (entry accent)
    let section = 'battle';   // harmony in use: 'intro' | 'battle' | 'critical' | 'boss'
    let pendingSection = '';  // confirmed section, applied on the next bar line
    let secTarget = '', secCount = 0; // section hysteresis (polls)
    let curStep = 0;           // step index being scheduled (0..127), for bar-aware decisions
    let formPass = 0;         // completed trips through the 8-bar form
    const stats = { fills: 0, accents: 0 }; // arrangement events, for _state()
    let lastEval = 0;
    let masterVol, bassVol, arpVol, leadVol, kickVol, snareVol, hatVol, droneVol;
    let bassSynth, arpSynth, leadSynth, leadVibrato, leadDelay, stingSynth, kick, snare, hat, drone;
    let seqPlay = null, seqDefeat = null;

    const LEGACY_ARR = /(?:\?|&)music=v2(?:&|$)/.test(location.search);

    // Scene sections: off unless asked for (?music=v4); ?scene= lists the ones
    // to use, so each can be auditioned on its own.
    const OPT = new URLSearchParams(location.search);
    const SCENES = OPT.get('music') === 'v4';
    const SCENE_SET = SCENES ? new Set((OPT.get('scene') || 'intro,critical').split(',')) : new Set();
    const HAS_INTRO = SCENE_SET.has('intro'), HAS_CRITICAL = SCENE_SET.has('critical');
    const INTRO_MIN_PASSES = 1, INTRO_PASSES = 2; // opening: ≥1 form, hands off once fully through INTRO_PASSES
    const CRITICAL_HOLD = 8;    // polls (≈2s) the run must stay calm before leaving 'critical'

    const LEVEL_BPM = { 1: 112, 2: 120, 3: 128, 4: 136 };
    const MASTER_DB = -2;          // music bus level; limiter below catches layer-stack peaks
    const PAUSE_DUCK_DB = -13;     // pause ducks the bus by 11dB
    // Chord vocabulary (midi note numbers, resolved to names on init).
    const CHORDS = {
        Am: { bass: 45, arp: [57, 60, 64, 69] },
        F:  { bass: 41, arp: [57, 60, 65, 69] },
        C:  { bass: 48, arp: [55, 60, 64, 67] },
        G:  { bass: 43, arp: [55, 59, 62, 67] },
        E:  { bass: 40, arp: [56, 59, 64, 68] }, // dominant — B-section pull
        Dm: { bass: 38, arp: [57, 62, 65, 69] },
        Bb: { bass: 46, arp: [58, 62, 65, 70] }, // Neapolitan — critical-section danger cue
    };
    // 8-bar forms: normal play ends on the E dominant so the loop breathes;
    // the boss stomp holds chords 2 bars for a heavier, darker tread.
    const FORM_NORMAL = ['Am', 'F', 'C', 'G', 'Am', 'G', 'F', 'E'];
    const FORM_BOSS = ['Am', 'Am', 'F', 'F', 'G', 'G', 'E', 'E'];
    // Scenes: the opening lives in the relative major and ends on its dominant;
    // critical runs i–iv–V with a bII stab and parks on the dominant.
    const FORM_INTRO = ['C', 'G', 'Am', 'F', 'C', 'G', 'F', 'G'];
    const FORM_CRITICAL = ['Am', 'Dm', 'E', 'Am', 'F', 'Bb', 'E', 'E'];
    const ARP_PATTERN = [0, 1, 2, 3, 0, 1, 2, 3, 0, 1, 2, 3, 3, 2, 1, 0];
    const ARP_MIRROR = ARP_PATTERN.slice().reverse(); // answering passes: same chord tones, other contour
    // Lead melodies: sparse {step: midi} over each 4-bar half, plus a 2-bar
    // boss riff (chromatic G→G# slide) that loops 4x across the stomp form.
    const LEAD_A_RAW = { 0: 76, 4: 72, 8: 69, 12: 71, 14: 72, 16: 74, 18: 72, 24: 69, 32: 76, 36: 79, 40: 76, 44: 74, 48: 74, 50: 71, 56: 67, 62: 71 };
    const LEAD_B_RAW = { 0: 69, 4: 72, 8: 76, 12: 81, 16: 79, 20: 74, 24: 71, 28: 74, 32: 72, 34: 74, 36: 76, 40: 77, 44: 76, 48: 71, 52: 68, 56: 64 };
    const LEAD_BOSS_RAW = { 0: 69, 2: 69, 4: 68, 6: 69, 8: 72, 12: 71, 16: 69, 18: 67, 20: 68, 24: 64, 30: 68 };
    // Scene leads, same 64-step (4-bar) maps as A/B.
    const LEAD_INTRO_A_RAW = { 0: 76, 6: 74, 8: 72, 16: 74, 20: 71, 24: 67, 28: 69, 32: 72, 36: 69, 40: 72, 44: 76, 48: 77, 52: 76, 56: 74, 60: 72 };
    const LEAD_INTRO_B_RAW = { 0: 74, 4: 76, 8: 79, 16: 79, 20: 76, 24: 74, 28: 71, 32: 72, 34: 74, 36: 76, 40: 77, 44: 76, 48: 74, 52: 71, 56: 74, 58: 71, 60: 67 };
    // Critical: alarm-like repeated notes, answered by a siren slide into the dominant.
    const LEAD_CRITICAL_A_RAW = { 0: 81, 4: 84, 8: 81, 12: 77, 16: 74, 20: 77, 24: 74, 28: 77, 32: 80, 36: 83, 40: 80, 44: 80, 48: 81, 52: 84, 56: 81, 60: 77 };
    const LEAD_CRITICAL_B_RAW = { 0: 84, 4: 81, 8: 77, 12: 81, 16: 82, 20: 77, 24: 74, 28: 70, 32: 80, 34: 80, 36: 83, 40: 80, 44: 76, 48: 80, 52: 80, 56: 83, 58: 81, 60: 80, 62: 76 };
    let chordData = {}, LEAD_A, LEAD_B, LEAD_BOSS, LEAD_INTRO, LEAD_CRITICAL;

    // ---- CC0 screen loops (<audio> elements, independent of Tone) ----
    const CC_TRACKS = !/(?:\?|&)ccmusic=0/.test(location.search);
    const screenTracks = CC_TRACKS ? {
        menu: makeTrack('audio/menu-loop.ogg', 0.8),
        over: makeTrack('audio/gameover-loop.ogg', 0.75),
    } : null;
    let currentTrack = null;   // the track the current screen wants — silent while !canPlay()
    let hiddenAway = document.hidden; // app backgrounded / tab switched

    // Tone's master mute (audio.js SFX.setMuted, VK catalog rule 2.2.5) never
    // reaches these elements, so they follow the toggle themselves.
    const isMuted = () => typeof SFX !== 'undefined' && SFX.isMuted();
    const canPlay = () => !isMuted() && !hiddenAway;

    function makeTrack(url, vol) {
        const el = new Audio(url);
        el.loop = true;
        el.preload = 'auto';
        el.volume = 0;
        el._vol = vol;
        return el;
    }

    function fadeAudio(el, to, ms, then) {
        const from = el.volume, t0 = performance.now();
        clearInterval(el._fade);
        el._fade = setInterval(() => {
            const k = Math.min(1, (performance.now() - t0) / ms);
            el.volume = Math.max(0, Math.min(1, from + (to - from) * k));
            if (k >= 1) { clearInterval(el._fade); if (then) then(); }
        }, 50);
    }

    function playTrack(name, fadeMs) {
        if (!screenTracks || currentTrack === name) return;
        stopTrack(fadeMs);
        currentTrack = name;
        if (canPlay()) startAudio(name, fadeMs);
    }

    // Muted or hidden: the track stays current but silent, and starts here
    // once sound is allowed again.
    function startAudio(name, fadeMs) {
        const el = screenTracks[name];
        const p = el.play();
        if (p) p.catch(() => { if (currentTrack === name) currentTrack = null; }); // autoplay blocked → gesture hook retries
        fadeAudio(el, el._vol, fadeMs || 800);
    }

    function stopTrack(fadeMs) {
        if (!screenTracks || !currentTrack) return;
        const el = screenTracks[currentTrack];
        currentTrack = null;
        hush(el, fadeMs || 400, true);
    }

    // Fade to silence, then pause (rewind only when the screen is done with it).
    function hush(el, ms, rewind) {
        fadeAudio(el, 0, ms, () => { el.pause(); if (rewind) el.currentTime = 0; });
    }

    // Re-evaluate after a mute toggle or a visibility change.
    function syncTracks(ms) {
        if (!screenTracks) return;
        if (canPlay()) { if (currentTrack) startAudio(currentTrack, ms); }
        else Object.values(screenTracks).forEach(el => hush(el, ms, false));
    }

    // Browsers without a gesture policy (Android WebView) start right away;
    // desktop Chrome waits for the first pointer/key event on the menu.
    (function armScreenMusic() {
        if (!screenTracks) return;
        const kick = () => {
            if (mode !== 'idle') { removeHooks(); return; }
            playTrack('menu', 400);
            if (currentTrack) removeHooks();
        };
        const removeHooks = () => {
            document.removeEventListener('pointerdown', kick, true);
            document.removeEventListener('keydown', kick, true);
        };
        document.addEventListener('pointerdown', kick, true);
        document.addEventListener('keydown', kick, true);
        playTrack('menu', 400);
    })();

    window.addEventListener('nn-sound-change', () => syncTracks(150));

    // Page hidden (app backgrounded, tab switched): the browser stops the game
    // loop, so freeze the music instead of playing on behind a frozen game.
    document.addEventListener('visibilitychange', () => setAway(document.hidden));

    function setAway(hidden) {
        hiddenAway = hidden;
        syncTracks(150);
        if (!started || !ready) return;
        try {
            const transport = Tone.getTransport();
            if (hiddenAway) { if (transport.state === 'started') transport.pause(); }
            else {
                Tone.getContext().resume().catch(() => {});
                if (transport.state === 'paused') transport.start();
                masterVol.volume.rampTo(MASTER_DB, 0.5);
            }
        } catch (e) {}
    }

    function midiToNote(m) { return Tone.Frequency(m, 'midi').toNote(); }

    function prepLead(raw) {
        const lo = [], hi = [];
        Object.keys(raw).forEach(k => { lo[k] = midiToNote(raw[k]); hi[k] = midiToNote(raw[k] + 12); });
        return { lo, hi };
    }

    function buildNoteTables() {
        Object.keys(CHORDS).forEach(k => {
            const c = CHORDS[k];
            chordData[k] = {
                bass: midiToNote(c.bass), bassHi: midiToNote(c.bass + 12),
                arp: c.arp.map(midiToNote), arpHi: c.arp.map(m => midiToNote(m + 12)),
            };
        });
        LEAD_A = prepLead(LEAD_A_RAW);
        LEAD_B = prepLead(LEAD_B_RAW);
        LEAD_BOSS = prepLead(LEAD_BOSS_RAW);
        LEAD_INTRO = { A: prepLead(LEAD_INTRO_A_RAW), B: prepLead(LEAD_INTRO_B_RAW) };
        LEAD_CRITICAL = { A: prepLead(LEAD_CRITICAL_A_RAW), B: prepLead(LEAD_CRITICAL_B_RAW) };
    }

    // ---- Situation assessment (cheap reads only, ~4x/sec) ----
    function computeTargetIntensity() {
        const enemyList = EntityManager.getEntitiesWith('Enemy');
        const enemies = enemyList.length;
        const diff = gameState.difficultyMultiplier;
        // No mothership (solo run): nothing to lose at the centre, so this
        // pressure term simply never fires.
        const msPct = gameState.hasMothership ? gameState.mothershipHealth / CONFIG.MOTHERSHIP_MAX_HP : 1;
        bossActive = enemyList.some(e => e.Enemy.type === 'dreadnought');
        let lvl;
        if (bossActive) lvl = 4; // boss music while it lives
        else if (msPct < 0.30 || enemies >= 30 || diff >= 1.7) lvl = 4;
        else if (enemies >= 16 || diff >= 1.35 || gameState.combo >= 6) lvl = 3;
        else if (enemies >= 7 || diff >= 1.15) lvl = 2;
        else lvl = 1;
        if (gameState.multiplierTimer > 0) lvl = Math.min(4, lvl + 1);
        return lvl;
    }

    // Which harmony the run calls for. The opening is one-way: once left, a
    // calm moment brings back 'battle', never 'intro'. Its time limit is
    // decided a bar early, so the hand-off lands on bar 0 of the form rather
    // than a bar after the boundary.
    function computeTargetSection(lvl) {
        if (bossActive) return 'boss';
        if (section === 'intro') {
            const through = formPass + (curStep >= 112 ? 1 : 0); // forms completed or in their last bar
            if (through < INTRO_PASSES && (formPass < INTRO_MIN_PASSES || lvl < 2)) return 'intro';
        }
        return (HAS_CRITICAL && lvl >= 4) ? 'critical' : 'battle';
    }

    function applyIntensity(lvl) {
        intensity = lvl;
        pendingLevel = 0;
        const transport = Tone.getTransport();
        try { transport.bpm.rampTo(LEVEL_BPM[lvl], 2); } catch (e) {}
        // Drone = mothership-critical layer, enters/exits with the level.
        try {
            if (lvl >= 4) drone.triggerAttack(['A2', 'D#3']);
            else drone.releaseAll();
        } catch (e) {}
    }

    // ---- One 16th-note step of the gameplay loop (128 steps = 8 bars) ----
    function playStep(time, step) {
        if (mode !== 'play' || !ready) return;
        try {
            curStep = step;
            // Layer and section changes land on bar lines; boss entries are applied at once.
            let landed = 0; // an up-shift landing on this downbeat
            let secLanded = false; // a section change landing on this bar line
            if (step % 16 === 0 && pendingSection && pendingSection !== section) {
                section = pendingSection; pendingSection = ''; secLanded = true;
            }
            if (step % 16 === 0 && pendingLevel && pendingLevel !== intensity) {
                landed = pendingLevel - intensity;
                applyIntensity(pendingLevel);
            }
            const bar = Math.floor(step / 16), s = step % 16;
            if (step === 127) formPass++;
            const lvl = intensity;
            const od = gameState.overdriveTimer > 0;
            const boss = section === 'boss';
            const form = { intro: FORM_INTRO, battle: FORM_NORMAL, critical: FORM_CRITICAL, boss: FORM_BOSS }[section];
            const ch = chordData[form[bar]];
            // An up-shift or an incoming section is waiting for the next bar line
            const rising = pendingLevel > intensity || (!!pendingSection && pendingSection !== section);
            const lead = { intro: LEAD_INTRO, battle: null, critical: LEAD_CRITICAL, boss: LEAD_BOSS }[section];

            // Alternate passes answer the first half: lead out (overdrive and
            // full intensity keep it), arp mirrored.
            const answer = !LEGACY_ARR && formPass % 2 === 1 && bar < 4 && !boss && lvl < 4;

            // Lead: written A/B melodies from level 2, boss riff under the boss,
            // section melodies; the opening carries its tune even when calm.
            // Overdrive powerup screams +12.
            if ((lvl >= 2 || section === 'intro') && !(answer && !od)) {
                const map = lead || (bar < 4 ? LEAD_A : LEAD_B);
                const half = map.A ? (bar < 4 ? map.A : map.B) : map;
                const note = (od ? half.hi : half.lo)[boss ? step % 32 : step % 64];
                if (note) leadSynth.triggerAttackRelease(note, '8n', time, section === 'intro' ? 0.45 : 0.55);
            }
            // Arp: NES fake-chord trick — pulse cycling chord tones.
            // 8th notes when calm, 16ths from level 2.
            if (lvl >= 2 || s % 2 === 0) {
                const note = (od ? ch.arpHi : ch.arp)[(answer ? ARP_MIRROR : ARP_PATTERN)[s]];
                arpSynth.triggerAttackRelease(note, '32n', time, od ? 0.8 : (lvl >= 2 ? 0.6 : 0.45));
            }
            // Bass: roots on 8ths; octave bounce from level 3; 16th pickups at 4.
            if (s % 2 === 0 || (lvl >= 4 && (s === 6 || s === 14))) {
                const hi = lvl >= 3 ? (Math.floor(s / 2) % 2 === 1) : false;
                bassSynth.triggerAttackRelease(hi ? ch.bassHi : ch.bass, '8n', time, 0.9);
            }
            // Drums: kick+offbeat hats at 2, snare+16th hats at 3, syncopation at 4.
            if (lvl >= 2 && (s === 0 || s === 4 || s === 8 || s === 12)) kick.triggerAttackRelease('A1', '8n', time, lvl >= 4 ? 1 : 0.8);
            if (lvl >= 4 && s === 10) kick.triggerAttackRelease('A1', '16n', time, 0.6);
            if (lvl >= 2 && (s === 4 || s === 12)) snare.triggerAttackRelease('16n', time, 0.7);
            // Snare roll over the last beat before an up-shift lands; otherwise
            // a ramp on the last bar of the form as a fill back to the top.
            if (!LEGACY_ARR && rising && s >= 12) {
                snare.triggerAttackRelease('16n', time, 0.3 + (s - 12) * 0.18);
                if (s === 15) stats.fills++;
            } else if (lvl >= 2 && bar === 7 && s >= 12) {
                snare.triggerAttackRelease('16n', time, 0.3 + (s - 12) * 0.15);
            }
            // Accent the downbeat an up-shift or a section change lands on, and a boss entry.
            if (!LEGACY_ARR && (landed > 0 || secLanded || (boss && !lastBoss))) {
                snare.triggerAttackRelease('8n', time, 0.95);
                if (!(lvl >= 2 && s === 0)) kick.triggerAttackRelease('A1', '8n', time, 1);
                stats.accents++;
            }
            if (lvl >= 3) hat.triggerAttackRelease('64n', time, s % 2 === 1 ? 0.6 : 0.35);
            else if (lvl >= 2 && s % 2 === 0) hat.triggerAttackRelease('64n', time, s % 4 === 2 ? 0.5 : 0.3);
            else if (lvl >= 1 && (s === 2 || s === 6 || s === 10 || s === 14)) hat.triggerAttackRelease('64n', time, 0.3);
            lastBoss = boss;
        } catch (e) {}
    }

    // ---- Sparse minor-key ambience for the game-over screen (4 bars @ 8n) ----
    // Legacy fallback (?ccmusic=0); the CC0 game-over loop takes over otherwise.
    const DEFEAT_BASS = { 0: 'A2', 8: 'G2', 16: 'F2', 24: 'E2' };
    const DEFEAT_PLUCK = { 6: 'A4', 14: 'E4', 22: 'C4', 30: 'B3' };
    function defeatStep(time, step) {
        if (mode !== 'defeat' || !ready) return;
        try {
            if (DEFEAT_BASS[step]) bassSynth.triggerAttackRelease(DEFEAT_BASS[step], '4n', time, 0.6);
            if (DEFEAT_PLUCK[step]) arpSynth.triggerAttackRelease(DEFEAT_PLUCK[step], '16n', time, 0.35);
        } catch (e) {}
    }

    function playSting(mothershipDead) {
        const t = Tone.now();
        try {
            const notes = mothershipDead ? ['A3', 'G3', 'F3', 'E3'] : ['A4', 'G4', 'F4', 'E4'];
            stingSynth.triggerAttackRelease(notes[0], '8n', t, 0.9);
            stingSynth.triggerAttackRelease(notes[1], '8n', t + 0.4, 0.9);
            stingSynth.triggerAttackRelease(notes[2], '8n', t + 0.8, 0.9);
            stingSynth.triggerAttackRelease(notes[3], mothershipDead ? '1n' : '2n', t + 1.2, 0.9);
            if (mothershipDead) { kick.triggerAttackRelease('A0', '2n', t, 1); snare.triggerAttackRelease('2n', t, 0.9); }
        } catch (e) {}
    }

    function buildGraph() {
        const toDest = node => node.connect(masterVol);
        masterVol = new Tone.Volume(MASTER_DB);
        masterVol.connect(new Tone.Limiter(-1).toDestination());

        bassVol = new Tone.Volume(-8); toDest(bassVol);
        arpVol = new Tone.Volume(-14); toDest(arpVol);
        leadVol = new Tone.Volume(-3); toDest(leadVol);
        kickVol = new Tone.Volume(-6); toDest(kickVol);
        snareVol = new Tone.Volume(-13); toDest(snareVol);
        hatVol = new Tone.Volume(-20); toDest(hatVol);
        droneVol = new Tone.Volume(-18); toDest(droneVol);

        bassSynth = new Tone.Synth({ oscillator: { type: 'triangle' }, envelope: { attack: 0.005, decay: 0.1, sustain: 0.6, release: 0.1 }, volume: -6 }).connect(bassVol);
        arpSynth = new Tone.Synth({ oscillator: { type: 'pulse', width: 0.3 }, envelope: { attack: 0.001, decay: 0.08, sustain: 0, release: 0.05 }, volume: -4 }).connect(arpVol);
        // Lead: square with vibrato into a dotted-8th echo — the "alive" chiptune tricks.
        leadSynth = new Tone.Synth({ oscillator: { type: 'square' }, envelope: { attack: 0.002, decay: 0.15, sustain: 0.2, release: 0.12 }, volume: -9 });
        leadVibrato = new Tone.Vibrato({ frequency: 5.5, depth: 0.15 });
        leadDelay = new Tone.FeedbackDelay({ delayTime: '8n.', feedback: 0.3, wet: 0.22 });
        leadSynth.chain(leadVibrato, leadDelay, leadVol);

        stingSynth = new Tone.Synth({ oscillator: { type: 'square' }, envelope: { attack: 0.001, decay: 0.2, sustain: 0.3, release: 0.3 }, volume: -10 }).connect(masterVol);

        kick = new Tone.MembraneSynth({ pitchDecay: 0.04, octaves: 6, envelope: { attack: 0.001, decay: 0.3, sustain: 0 }, volume: -4 }).connect(kickVol);

        snare = new Tone.NoiseSynth({ noise: { type: 'white' }, envelope: { attack: 0.001, decay: 0.15, sustain: 0 }, volume: -6 });
        const snareFilter = new Tone.Filter(1800, 'bandpass'); snare.connect(snareFilter); snareFilter.connect(snareVol);
        hat = new Tone.NoiseSynth({ noise: { type: 'white' }, envelope: { attack: 0.001, decay: 0.03, sustain: 0 }, volume: -2 });
        const hatFilter = new Tone.Filter(7000, 'highpass'); hat.connect(hatFilter); hatFilter.connect(hatVol);

        drone = new Tone.PolySynth(Tone.Synth, { oscillator: { type: 'sawtooth' }, envelope: { attack: 1.5, decay: 0.5, sustain: 0.9, release: 2.5 }, volume: -10, maxPolyphony: 2 });
        const droneFilter = new Tone.AutoFilter({ frequency: 0.1, baseFrequency: 200, octaves: 1.5 }).start();
        drone.connect(droneFilter); droneFilter.connect(droneVol);

        buildNoteTables();
        seqPlay = new Tone.Sequence(playStep, Array.from({ length: 128 }, (_, i) => i), '16n');
        seqDefeat = new Tone.Sequence(defeatStep, Array.from({ length: 32 }, (_, i) => i), '8n');
        ready = true;
    }

    return {
        // Call from the START-button gesture: unlocks audio and launches the play loop.
        start() {
            stopTrack(500); // menu loop out
            if (started || typeof Tone === 'undefined') return;
            try {
                Tone.start().then(() => {
                    if (!ready) buildGraph();
                    mode = 'play';
                    intensity = 0;
                    pendingLevel = 0;
                    bossActive = false; lastBoss = false; formPass = 0;
                    section = HAS_INTRO ? 'intro' : 'battle';
                    pendingSection = ''; secTarget = ''; secCount = 0;
                    stats.fills = 0; stats.accents = 0;
                    Tone.getTransport().bpm.value = LEVEL_BPM[1];
                    applyIntensity(1);
                    seqPlay.start(0);
                    Tone.getTransport().start();
                    started = true;
                }).catch(e => console.warn('Music init failed:', e));
            } catch (e) { console.warn('Music init failed:', e); }
        },

        // Cheap situation poll from the game loop; switches intensity with hysteresis.
        update() {
            if (!started || mode !== 'play' || !ready) return;
            const now = performance.now();
            if (now - lastEval < 250) return;
            lastEval = now;
            try {
                // Info-modal pause: duck the bus and hold the arrangement where
                // it is — the battle is frozen, so don't re-score it.
                const held = gameState.isPaused || hiddenAway;
                masterVol.volume.rampTo(held ? PAUSE_DUCK_DB : MASTER_DB, 0.5);
                if (held) { pendingTarget = 0; pendingCount = 0; secTarget = ''; secCount = 0; return; }
                const target = computeTargetIntensity();
                const tSection = computeTargetSection(target);
                // Dreadnought entry: skip hysteresis and quantization, hit now.
                if (target === 4 && bossActive) {
                    applyIntensity(4); pendingTarget = 0; pendingCount = 0;
                    section = 'boss'; pendingSection = ''; secTarget = ''; secCount = 0; return;
                }
                // Section: 2 agreeing polls to change; leaving 'critical' needs a
                // sustained calm so the harmony can't flip on a single poll.
                if (tSection !== section) {
                    // Scenes off: v3 behaviour — the harmony tracks the boss flag step for step.
                    if (!SCENES) { section = tSection; pendingSection = ''; secTarget = ''; secCount = 0; }
                    else if (tSection === secTarget) {
                        if (++secCount >= (section === 'critical' ? CRITICAL_HOLD : 2)) {
                            secCount = 0; secTarget = ''; pendingSection = tSection;
                        }
                    } else { secTarget = tSection; secCount = 1; }
                } else { secTarget = ''; secCount = 0; pendingSection = ''; }
                // Level: 2 agreeing polls, then on the next bar line.
                if (target !== intensity) {
                    if (target === pendingTarget) {
                        if (++pendingCount >= 2) { pendingCount = 0; pendingTarget = 0; pendingLevel = target; }
                    } else { pendingTarget = target; pendingCount = 1; }
                } else { pendingTarget = 0; pendingCount = 0; }
            } catch (e) {}
        },

        // Layers out, plays a sting, then the CC0 game-over loop (legacy
        // ambience under ?ccmusic=0).
        onGameOver(mothershipDead) {
            if (!started || mode !== 'play' || !ready) return;
            try {
                mode = 'defeat';
                seqPlay.stop();
                drone.releaseAll();
                const transport = Tone.getTransport();
                transport.bpm.rampTo(66, 1.5);
                playSting(mothershipDead);
                if (screenTracks) {
                    setTimeout(() => { if (mode === 'defeat') playTrack('over', 1500); }, 1600);
                } else {
                    seqDefeat.start('+1.5m');
                }
            } catch (e) {}
        },
        // Read-only introspection for debugging/verification.
        _state() {
            return {
                ready, started, mode, intensity, pendingLevel, boss: bossActive,
                section, pendingSection, scenes: SCENES ? [...SCENE_SET] : [],
                pass: formPass, fills: stats.fills, accents: stats.accents, legacyArr: LEGACY_ARR,
                bpm: ready ? Tone.getTransport().bpm.value : 0,
                cc: !!screenTracks, track: currentTrack,
                // is the current track's element really sounding?
                trackLive: !!(screenTracks && currentTrack && !screenTracks[currentTrack].paused),
                muted: isMuted(), hidden: hiddenAway, paused: gameState.isPaused,
                transport: ready ? Tone.getTransport().state : 'n/a',
                pos: ready ? +Tone.getTransport().seconds.toFixed(2) : 0,
                master: ready ? masterVol.volume.value : MASTER_DB,
            };
        },
        // Test seam for the visibilitychange reaction — embedded test browsers
        // never report a hidden page, so automation drives it directly.
        _setHidden: setAway,
    };
})();

// ============================================
