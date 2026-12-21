// UI & GAME FLOW
// ============================================
function checkWeaponUnlocks() {
    Object.keys(WEAPONS).forEach(weaponKey => {
        if (gameState.totalKills >= WEAPONS[weaponKey].unlockKills && !gameState.unlockedWeapons.has(weaponKey)) {
            gameState.unlockedWeapons.add(weaponKey);
            showUnlockNotification(weaponKey); SFX.unlock(); updateWeaponUI();
        }
    });
}
function showUnlockNotification(weapon) {
    const notif = document.getElementById('unlock-notification');
    const names = { pulse: T('PULSE CANNON'), spread: T('SPREAD SHOT'), laser: T('LASER BEAM'), missile: T('HOMING MISSILES') };
    notif.innerHTML = `${T('WEAPON UNLOCKED')}<br>${names[weapon]}`;
    notif.style.opacity = 1;
    const fade = { o: 1 };
    new TWEEN.Tween(fade).to({ o: 0 }, 500).delay(2000).onUpdate(() => { notif.style.opacity = fade.o; }).start();
}
function selectWeapon(weaponName) {
    if (gameState.unlockedWeapons.has(weaponName)) { gameState.currentWeapon = weaponName; SFX.modeSwitch(); updateWeaponUI(); }
}
function updateWeaponUI() {
    document.querySelectorAll('.weapon-slot').forEach(slot => {
        if (slot.id === 'blink-button') return; 
        const weapon = slot.dataset.weapon;
        if (gameState.unlockedWeapons.has(weapon)) {
            slot.classList.remove('locked');
            if (gameState.currentWeapon === weapon) slot.classList.add('active'); else slot.classList.remove('active');
        } else { slot.classList.add('locked'); slot.classList.remove('active'); }
    });
}
function updateModeVisuals() {
    const modeBtn = document.getElementById('mode-toggle-button');
    const isShoot = gameState.mode === 'shoot' || (gameState.mode === 'auto' && gameState.autoAction === 'shoot');
    
    if (isShoot) {
        playerMesh.material.color.setHex(CONFIG.PLAYER_COLOR_SHOOT); playerGlow.material.color.setHex(CONFIG.PLAYER_COLOR_SHOOT);
        modeRing.material.opacity = 0.8;
    } else {
        playerMesh.material.color.setHex(CONFIG.PLAYER_COLOR_MOVE); playerGlow.material.color.setHex(CONFIG.PLAYER_COLOR_MOVE);
        modeRing.material.opacity = 0;
    }
    
    if (gameState.mode === 'shoot') {
        modeBtn.classList.add('shoot');
        modeBtn.classList.remove('auto');
        modeBtn.innerHTML = T('MODE<br>SHOOT');
    } else if (gameState.mode === 'auto') {
        modeBtn.classList.remove('shoot');
        modeBtn.classList.add('auto');
        modeBtn.innerHTML = T('MODE<br>AUTO');
    } else {
        modeBtn.classList.remove('shoot');
        modeBtn.classList.remove('auto');
        modeBtn.innerHTML = T('MODE<br>MOVE');
    }
}

function setPowerupTimer(id, fraction) {
    const el = document.querySelector('#' + id + ' .powerup-timer');
    if (el) el.style.width = `${Math.max(0, Math.min(1, fraction)) * 100}%`;
}
function updateMothershipUI() {
    if (!gameState.hasMothership) return;
    const bar = document.getElementById('mothership-health-bar');
    const percent = Math.max(0, (gameState.mothershipHealth / CONFIG.MOTHERSHIP_MAX_HP) * 100);

    const currentHeight = parseFloat(bar.style.height) || 100;
    const tweenObj = { h: currentHeight };
    new TWEEN.Tween(tweenObj)
        .to({ h: percent }, 200)
        .onUpdate(() => { bar.style.height = `${tweenObj.h}%`; })
        .start();

    if (percent < 30) bar.style.background = '#ff0044';
    else if (percent < 60) bar.style.background = '#ffaa00';
    else bar.style.background = '#ff8800';

    const pct = document.getElementById('mothership-pct');
    pct.textContent = `${Math.round(percent)}%`;
    pct.style.color = bar.style.background;
    const container = document.getElementById('mothership-bar-container');
    if (percent < 25) container.classList.add('critical');
    else container.classList.remove('critical');
}

// ---- run setup: difficulty + mothership, picked on the start screen ----
// Rebuilds the pre-run world to match the choice, so it is safe to call again
// every time the player switches (the selectors are gone once a run starts).
function applySetup() {
    const want = gameState.hasMothership ? DIFFICULTIES[gameState.difficulty].startTurrets : 0;
    while (turrets.length > want) mothershipGroup.remove(turrets.pop().mesh);
    while (turrets.length < want) addTurret();
    mothershipGroup.visible = gameState.hasMothership;
    document.getElementById('mothership-ui').style.display = gameState.hasMothership ? '' : 'none';
    document.getElementById('start-title').innerHTML = gameState.hasMothership ? T('NEON NEXUS<br>DEFEND THE MOTHERSHIP') : T('NEON NEXUS<br>NO MOTHERSHIP');

    const DIFFICULTY_NAME = { normal: 'NORMAL', hard: 'HARD' };
    document.getElementById('setup-label-difficulty').textContent = T('DIFFICULTY');
    document.getElementById('setup-label-mothership').textContent = T('MOTHERSHIP');
    document.querySelectorAll('[data-difficulty]').forEach(b => {
        b.textContent = T(DIFFICULTY_NAME[b.dataset.difficulty]);
        b.classList.toggle('active', b.dataset.difficulty === gameState.difficulty);
    });
    document.querySelectorAll('[data-mothership]').forEach(b => {
        b.textContent = T(b.dataset.mothership === '1' ? 'DEFEND' : 'SOLO');
        b.classList.toggle('active', (b.dataset.mothership === '1') === gameState.hasMothership);
    });
}

function toggleMode() {
    if (gameState.mode === 'auto') gameState.mode = 'move';
    else if (gameState.mode === 'move') gameState.mode = 'shoot';
    else gameState.mode = 'auto';
    SFX.modeSwitch();
    updateModeVisuals();
}

// The run's table is chosen by setup: solo scores never touch the mothership
// table that feeds VK cloud sync and the leaderboard.
function addHighScore(score) {
    const solo = !gameState.hasMothership;
    const table = solo ? 'highScoresSolo' : 'highScores';
    gameState[table] = gameState[table].concat(score).sort((a, b) => b - a).slice(0, 5);
    localStorage.setItem(solo ? 'neonNexusHighScoresSolo' : 'neonNexusHighScores', JSON.stringify(gameState[table]));
    if (window.VKSync) VKSync.pushSoon();
    updateHighScoreUI();
}
function updateHighScoreUI() {
    const table = gameState.hasMothership ? gameState.highScores : gameState.highScoresSolo;
    const title = document.querySelector('#highscore-table h3');
    if (title) title.textContent = T(gameState.hasMothership ? 'TOP RUNS' : 'TOP SOLO RUNS');
    const list = document.getElementById('hs-list'); let html = '';
    if (table.length > 0) { table.forEach((s, i) => { html += `<div class="hs-row"><span class="hs-rank">${i+1}.</span> <span class="hs-val">${s}</span></div>`; }); }
    else { html = `<div style="text-align:center; color:#aaa;">${T('No scores yet')}</div>`; }
    if(list) list.innerHTML = html;
}
function updateScore(points, killX, killY) {
    let pointsToAdd = points * gameState.combo;
    if (gameState.multiplierTimer > 0) pointsToAdd *= 2;
    gameState.score += pointsToAdd; gameState.enemiesKilled++;
    gameState.combo = Math.min(gameState.combo + 1, 10); gameState.comboTimer = CONFIG.COMBO_TIMEOUT;
    if (gameState.enemiesKilled % 10 === 0) gameState.difficultyMultiplier += 0.05;
    if (gameState.combo > 1 && killX !== undefined) spawnWorldCombo(killX, killY, gameState.combo);
    updateUI();
}
function spawnWorldCombo(worldX, worldY, combo) {
    if (document.querySelectorAll('.world-combo').length > 12) return;
    const v = new THREE.Vector3(worldX, worldY, 0).project(camera);
    const el = document.createElement('div');
    el.className = 'world-combo';
    el.textContent = `x${combo}`;
    el.style.left = `${(v.x * 0.5 + 0.5) * window.innerWidth}px`;
    el.style.top = `${(-v.y * 0.5 + 0.5) * window.innerHeight}px`;
    document.getElementById('game-container').appendChild(el);
    setTimeout(() => el.remove(), 900);
}
function updateUI() {
    document.getElementById('score').textContent = `◈ ${gameState.score}`;
    updateHighScoreUI();
}
function hitPlayer() {
    if (gameState.shield) {
        SFX.shieldHit(); gameState.shield = false; playerShieldMesh.visible = false;
        document.getElementById('shield-status').style.display = 'none';
        createExplosion(playerEntity.Position.x, playerEntity.Position.y, 0x00aaff, 20);
        return;
    }
    gameOver(false);
}
function gameOver(isMothershipDead) {
    SFX.playerHit();
    if (typeof Music !== 'undefined') Music.onGameOver(isMothershipDead);
    gameState.isGameOver = true;
    addHighScore(gameState.score);
    // Solo runs play by different rules — keep them off the global board.
    if (window.VKSync) { if (gameState.hasMothership) VKSync.submitScore(gameState.score); VKSync.pushNow(); VKSync.maybeInterstitial(); }
    
    const gameOverText = document.getElementById('game-over-text');
    if (isMothershipDead) {
        gameState.isMothershipDead = true;
        gameOverText.textContent = T('MOTHERSHIP DESTROYED');
        createExplosion(0, 0, 0xff8800, 50); 
        mothershipGroup.visible = false;
    } else {
        gameOverText.textContent = T('CORE DESTROYED');
        createExplosion(playerEntity.Position.x, playerEntity.Position.y, playerMesh.material.color.getHex(), 30);
        playerMesh.visible = false; playerGlow.visible = false; playerShieldMesh.visible = false; modeRing.visible = false;
    }
    
    document.getElementById('game-over').classList.add('show');
    gameState.combo = 1; gameState.comboTimer = 0;
}

function updateCombo() {
    if (gameState.comboTimer > 0) { gameState.comboTimer--; if (gameState.comboTimer === 0) { gameState.combo = 1; updateUI(); } }
}

// ============================================
