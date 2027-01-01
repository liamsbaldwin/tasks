-- The app: opens on the saved grid at once, asks Marginalia for fresh counts, and offers to make
-- the grid the reader's lock screen. bundle.mjs puts src/grid.lua in front of this as `P`.
local W, H = P.W, P.H
local BTN_Y, BTN_H = 728, 56

local M = nil                 -- what the screen shows (P.model)
local img = nil               -- the Worker's picture of it, decoded (P.image)
local fetched = nil           -- when the saved answer came (epoch seconds)
local busy = false
local status = nil
local ERR = nil
local desk = nil              -- why the desk widget could not be updated, shown after a refresh

local function redraw() pcall(function() ctx:invalidate() end) end

local function rebuild(data, at)
  M = P.model(data, P.clock())
  if img then pcall(function() img:release() end) end
  img = P.image()
  local ok, detail = P.publish_widget(M, P.stamp(at, P.clock()))
  -- only a problem is worth a line on screen
  desk = (not ok and detail) and ('Desk widget: ' .. detail) or nil
end

local function refresh()
  if busy then return end
  pcall(function() ctx.net:keep_wifi(2 * 60 * 1000) end)
  busy, status = true, 'Asking Marginalia...'
  local sent = P.fetch(function(data, err)
    busy = false
    if data then
      fetched = tonumber(P.read('fetched.txt')) or fetched
      rebuild(data, fetched)
      status = desk
    else
      status = 'Could not update: ' .. tostring(err):sub(1, 36)
    end
    redraw()
  end)
  if not sent then busy, status = false, 'No network here. Is Wi-Fi on?' end
end

------------------------------------------------------------------ lock screen

local function lock_on()
  local L = ctx.lockscreen
  if not L then return false end
  local ok, on = pcall(function() return L:is_default() end)
  return ok and on == true
end

local function toggle_lock()
  local L = ctx.lockscreen
  if not L then status = 'This firmware has no app lock screen.'; return end
  if lock_on() then
    pcall(function() L:clear_default() end)
    status = 'Lock screen: back to the reader\'s own.'
  else
    pcall(function() L:set_default() end)
    status = 'Lock screen: your grid, updated hourly.'
  end
end

local function buttons()
  return { busy and 'Updating...' or 'Refresh', lock_on() and 'Lock screen: on' or 'Set lock screen' }
end

local function button_rect(k, n)
  local bw = (W - 24 - (n - 1) * 10) // n
  return 12 + (k - 1) * (bw + 10), BTN_Y, bw, BTN_H
end

------------------------------------------------------------------ host callbacks

function on_draw(c, g)
  g = g or c
  if not g then return end
  local ok, e = pcall(function()
    g:clear(0)
    if M then
      P.screen(g, M, 24, img)
    else
      g:text(24, 300, 'Marginalia', { font = ctx.fonts.large })
      g:text(24, 344, busy and 'Getting your writing progress...' or 'No counts yet. Turn Wi-Fi on and tap Refresh.',
        { font = ctx.fonts.medium })
    end
    local line = ERR and ('Error: ' .. ERR:sub(1, 44)) or status or (M and P.stamp(fetched, P.clock())) or nil
    if line then g:text(16, BTN_Y - 34, line, { font = ctx.fonts.small }) end
    local bs = buttons()
    for k, label in ipairs(bs) do
      local x, y, bw, bh = button_rect(k, #bs)
      g:rect(x, y, bw, bh)
      g:rect(x + 1, y + 1, bw - 2, bh - 2)
      -- a label too wide for its button (with 16px each side) drops to the small font
      local face = P.measure(label, 'medium') <= bw - 32 and 'medium' or 'small'
      local tw = P.measure(label, face)
      g:text(x + (bw - tw) // 2, y + (bh - (face == 'medium' and 24 or 18)) // 2, label, { font = ctx.fonts[face] })
    end
  end)
  if not ok then pcall(function() g:text(8, H - 24, 'draw error: ' .. tostring(e):sub(1, 40)) end) end
end

local last_key = 0
function on_input(c, ev)
  ev = ev or c
  ERR = nil
  local handled = true
  local ok, e = pcall(function()
    if type(ev) ~= 'table' then return end
    if ev.type == 'pointer' and ev.phase == 'up' then
      local x, y = ev.x or 0, ev.y or 0
      local bs = buttons()
      for k = 1, #bs do
        local bx, by, bw, bh = button_rect(k, #bs)
        if x >= bx and x < bx + bw and y >= by and y < by + bh then
          if k == 1 then refresh() else toggle_lock() end
          return
        end
      end
    elseif ev.type == 'key' then
      -- a side button refreshes; one press arrives as several events
      local t = tonumber(ev.time_ms) or 0
      if ev.key == 'back' then handled = false; return end
      if ev.phase == 'up' or t - last_key < 300 then return end
      last_key = t
      refresh()
    end
  end)
  if not ok then ERR = tostring(e) end
  redraw()
  return handled
end

function on_load(c)
  local ok, e = pcall(function()
    local data, at = P.load()
    if data then fetched = at; rebuild(data, at) end
    refresh()
  end)
  if not ok then ERR = tostring(e) end
end

function on_leave() pcall(function() ctx.net:keep_wifi(1) end) end

if rawget(_G, '__TEST') then
  __TEST.api = { P = P, model = function() return M end, status = function() return status end,
                 busy = function() return busy end }
end
