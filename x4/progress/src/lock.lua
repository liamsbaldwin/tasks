-- The lock screen: the grid, full screen, whenever the reader sleeps. The firmware wakes it every
-- hour (manifest: lockscreen.interval_sec, and ctx.lock:set_interval below); when the saved counts
-- are older than that, or from another day, it asks Marginalia again first (the manifest's
-- lockscreen "net": true gives the lock session ctx.net, API 2.26). The request goes out in
-- on_load; the session stays open until the answer redraws the screen, then ctx.lock:done().
-- In the store build (export.py) the lock screen cannot ask: it shows what the app last fetched.
-- bundle.mjs puts src/grid.lua in front of this as `P`.
local INTERVAL = 3600         -- ctx.lock:set_interval takes 30..3600 s
local SLACK = 120             -- a wake may come a minute or two early
local pending = false
local fresh = false           -- new counts came in this session: update the widget too

local function done()
  -- store: cut (the store's API gives a lock screen no network and no ctx.lock)
  pcall(function() ctx.lock:done() end)
  -- store: end
end

function on_load()
  pcall(function()
    local data, at = P.load()
    local now = P.clock()
    local age = (now and now.epoch and at) and (now.epoch - at) or math.huge
    local stale = not data or age >= INTERVAL - SLACK
    if data and now and now.y then
      local M = P.model(data, nil)
      if M and M.today < P.day(now.y, now.m, now.d) then stale = true end    -- a new day
    end
    -- store: cut
    if stale and ctx.net then
      pending = P.fetch(function(d)
        pending = false
        fresh = d ~= nil
        pcall(function() ctx:invalidate() end)         -- draw again, fresh or not; that draw ends it
      end)
    end
    pcall(function() ctx.lock:set_interval(INTERVAL) end)
    -- store: end
  end)
end

function on_draw(c, g)
  g = g or c
  if not g then return end
  local ok, err = pcall(function()
    g:clear(0)
    local data, at = P.load()
    local M = data and P.model(data, P.clock())
    if not M then
      g:text(24, 360, 'Marginalia', { font = ctx.fonts.large })
      g:text(24, 404, 'Open the app once with Wi-Fi on.', { font = ctx.fonts.medium })
      return
    end
    local img = P.image()
    P.screen(g, M, 80, img)
    if img then pcall(function() img:release() end) end
    if fresh then P.publish_widget(M, P.stamp(at, P.clock())); fresh = false end
    g:text(24, P.H - 44, P.stamp(at, P.clock()), { font = ctx.fonts.small })
  end)
  if not ok then pcall(function() g:text(10, 760, 'lock error: ' .. tostring(err):sub(1, 40)) end) end
  if not pending then done() end
end

function on_tick() end
function on_input() return false end
