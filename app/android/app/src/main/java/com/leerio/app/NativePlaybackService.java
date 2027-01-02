package com.leerio.app;

import android.app.PendingIntent;
import android.content.Intent;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import androidx.annotation.Nullable;
import androidx.media3.common.AudioAttributes;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.Player;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.session.LibraryResult;
import androidx.media3.session.MediaLibraryService;
import androidx.media3.session.MediaSession;
import androidx.media3.session.SessionError;
import com.google.common.collect.ImmutableList;
import com.google.common.util.concurrent.Futures;
import com.google.common.util.concurrent.ListenableFuture;
import java.util.List;
import org.json.JSONObject;

/** Owns the playlist, audio focus, notification and position independently of the WebView. */
@androidx.annotation.OptIn(markerClass = UnstableApi.class)
public final class NativePlaybackService extends MediaLibraryService {
    static NativePlaybackService instance;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private NativeBookCatalog catalog;
    private ExoPlayer player;
    private MediaLibrarySession session;
    private long sleepDeadline;
    private boolean sleepAtEnd;

    @Override public void onCreate() {
        super.onCreate();
        instance = this;
        catalog = new NativeBookCatalog(this);
        player = new ExoPlayer.Builder(this)
            .setAudioAttributes(new AudioAttributes.Builder().setUsage(C.USAGE_MEDIA)
                .setContentType(C.AUDIO_CONTENT_TYPE_SPEECH).build(), true)
            .setHandleAudioBecomingNoisy(true)
            .setWakeMode(C.WAKE_MODE_LOCAL)
            .setSeekBackIncrementMs(15_000)
            .setSeekForwardIncrementMs(30_000)
            .build();
        Intent activity = new Intent(this, MainActivity.class);
        PendingIntent pending = PendingIntent.getActivity(this, 0, activity,
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        session = new MediaLibrarySession.Builder(this, player, new LibraryCallback())
            .setSessionActivity(pending).build();
        player.addListener(new Player.Listener() {
            @Override public void onEvents(Player source, Player.Events events) {
                if (events.contains(Player.EVENT_PLAY_WHEN_READY_CHANGED) ||
                    events.contains(Player.EVENT_POSITION_DISCONTINUITY) ||
                    events.contains(Player.EVENT_PLAYBACK_STATE_CHANGED)) save();
            }
            @Override public void onPlayWhenReadyChanged(boolean ready, int reason) {
                if (!ready && sleepAtEnd && reason == Player.PLAY_WHEN_READY_CHANGE_REASON_END_OF_MEDIA_ITEM) {
                    setSleep(null);
                }
            }
        });
        handler.post(tick);
    }

    private final Runnable tick = new Runnable() {
        @Override public void run() {
            if (player == null) return;
            if (player.isPlaying()) save();
            if (sleepDeadline > 0 && SystemClock.elapsedRealtime() >= sleepDeadline) {
                player.pause();
                setSleep(null);
            }
            handler.postDelayed(this, 1000);
        }
    };

    private void save() {
        if (player == null || player.getPlaybackState() == Player.STATE_IDLE ||
            player.getPlaybackState() == Player.STATE_BUFFERING) return;
        MediaItem item = player.getCurrentMediaItem();
        if (item != null) catalog.savePosition(NativeBookCatalog.sourceId(item.mediaId),
            NativeBookCatalog.trackIndex(item.mediaId), player.getCurrentPosition(), System.currentTimeMillis());
    }

    void setSleep(@Nullable Integer minutes) {
        sleepAtEnd = minutes != null && minutes == -1;
        sleepDeadline = minutes != null && minutes > 0 ? SystemClock.elapsedRealtime() + minutes * 60_000L : 0;
        player.setPauseAtEndOfMediaItems(sleepAtEnd);
    }

    @Nullable Integer sleepMinutes() {
        if (sleepAtEnd) return 0;
        if (sleepDeadline <= 0) return null;
        return (int) Math.max(1, (sleepDeadline - SystemClock.elapsedRealtime() + 59_999) / 60_000);
    }

    @Override @Nullable public MediaLibrarySession onGetSession(MediaSession.ControllerInfo controller) {
        // Media3 asks for the session of an older browser, as the car is, before it knows who it is: onConnect decides
        return isUnnamed(controller) || mayConnect(controller) ? session : null;
    }

    private static boolean isUnnamed(MediaSession.ControllerInfo controller) {
        return MediaSession.ControllerInfo.LEGACY_CONTROLLER_PACKAGE_NAME.equals(controller.getPackageName())
            && controller.getUid() == -1;
    }

    private boolean mayConnect(MediaSession.ControllerInfo controller) {
        return CarAccess.allowed(own(controller), controller.isTrusted(), controller.getPackageName(),
            catalog.externalAllowed(), catalog.carAllowed());
    }

    private boolean own(MediaSession.ControllerInfo controller) {
        return getPackageName().equals(controller.getPackageName());
    }

    Player actualPlayer() { return player; }

    void refreshLibrary() {
        if (session != null) session.notifyChildrenChanged(NativeBookCatalog.ROOT, catalog.books().length(), null);
    }

    @Override public void onDestroy() {
        handler.removeCallbacksAndMessages(null);
        save();
        if (session != null) session.release();
        if (player != null) player.release();
        player = null;
        session = null;
        instance = null;
        super.onDestroy();
    }

    private final class LibraryCallback implements MediaLibrarySession.Callback {
        @Override public MediaSession.ConnectionResult onConnect(
            MediaSession session, MediaSession.ControllerInfo controller) {
            return mayConnect(controller) ? MediaLibrarySession.Callback.super.onConnect(session, controller)
                : MediaSession.ConnectionResult.reject();
        }

        @Override public ListenableFuture<LibraryResult<Void>> onSearch(
            MediaLibrarySession session, MediaSession.ControllerInfo browser, String query, @Nullable LibraryParams params) {
            try {
                if (!mayConnect(browser)) throw new SecurityException();
                session.notifySearchResultChanged(browser, query, catalog.search(query).size(), params);
                return Futures.immediateFuture(LibraryResult.ofVoid(params));
            } catch (Exception error) {
                return Futures.immediateFuture(LibraryResult.ofError(SessionError.ERROR_BAD_VALUE));
            }
        }

        @Override public ListenableFuture<LibraryResult<ImmutableList<MediaItem>>> onGetSearchResult(
            MediaLibrarySession session, MediaSession.ControllerInfo browser, String query,
            int page, int pageSize, @Nullable LibraryParams params) {
            try {
                if (!mayConnect(browser)) throw new SecurityException();
                List<MediaItem> matches = catalog.search(query);
                int from = (int) Math.min(matches.size(), Math.max(0L, (long) page * pageSize));
                int to = (int) Math.min(matches.size(), (long) from + Math.max(0, pageSize));
                return Futures.immediateFuture(LibraryResult.ofItemList(matches.subList(from, to), params));
            } catch (Exception error) {
                return Futures.immediateFuture(LibraryResult.ofError(SessionError.ERROR_BAD_VALUE));
            }
        }

        @Override public ListenableFuture<LibraryResult<MediaItem>> onGetLibraryRoot(
            MediaLibrarySession session, MediaSession.ControllerInfo browser, @Nullable LibraryParams params) {
            return Futures.immediateFuture(LibraryResult.ofItem(catalog.root(), params));
        }

        @Override public ListenableFuture<LibraryResult<ImmutableList<MediaItem>>> onGetChildren(
            MediaLibrarySession session, MediaSession.ControllerInfo browser, String parentId,
            int page, int pageSize, @Nullable LibraryParams params) {
            try {
                if (!mayConnect(browser)) {
                    return Futures.immediateFuture(LibraryResult.ofItemList(ImmutableList.of(), params));
                }
                List<MediaItem> children = catalog.children(parentId);
                int from = (int) Math.min(children.size(), Math.max(0L, (long) page * pageSize));
                int to = (int) Math.min(children.size(), (long) from + Math.max(0, pageSize));
                return Futures.immediateFuture(LibraryResult.ofItemList(children.subList(from, to), params));
            } catch (Exception error) {
                return Futures.immediateFuture(LibraryResult.ofError(SessionError.ERROR_BAD_VALUE));
            }
        }

        @Override public ListenableFuture<LibraryResult<MediaItem>> onGetItem(
            MediaLibrarySession session, MediaSession.ControllerInfo browser, String mediaId) {
            try {
                if (!mayConnect(browser)) throw new SecurityException();
                if (NativeBookCatalog.ROOT.equals(mediaId)) return Futures.immediateFuture(LibraryResult.ofItem(catalog.root(), null));
                JSONObject book = catalog.book(NativeBookCatalog.sourceId(mediaId));
                if (book == null) throw new IllegalArgumentException();
                MediaItem item = mediaId.startsWith("book:") ? catalog.bookItem(book)
                    : catalog.chapter(book, NativeBookCatalog.trackIndex(mediaId), false);
                return Futures.immediateFuture(LibraryResult.ofItem(item, null));
            } catch (Exception error) {
                return Futures.immediateFuture(LibraryResult.ofError(SessionError.ERROR_BAD_VALUE));
            }
        }

        @Override public ListenableFuture<MediaSession.MediaItemsWithStartPosition> onSetMediaItems(
            MediaSession session, MediaSession.ControllerInfo controller, List<MediaItem> requested,
            int startIndex, long startPositionMs) {
            try {
                if (!mayConnect(controller)) throw new SecurityException();
                if (requested.isEmpty()) return Futures.immediateFuture(
                    new MediaSession.MediaItemsWithStartPosition(ImmutableList.of(), C.INDEX_UNSET, C.TIME_UNSET));
                MediaItem request = requested.get(Math.max(0, Math.min(startIndex, requested.size() - 1)));
                String selected = request.mediaId;
                if (request.requestMetadata.searchQuery != null) {
                    List<MediaItem> matches = catalog.search(request.requestMetadata.searchQuery);
                    // Do not guess which book a driver meant if the query is ambiguous.
                    if (matches.size() != 1) throw new IllegalArgumentException("Select a matching book");
                    selected = matches.get(0).mediaId;
                }
                String id = NativeBookCatalog.sourceId(selected);
                JSONObject book = catalog.book(id);
                if (book == null) throw new IllegalArgumentException();
                List<MediaItem> items = catalog.playlist(book);
                int index = NativeBookCatalog.trackIndex(selected);
                long position = startPositionMs;
                if (index < 0) {
                    JSONObject saved = catalog.position(id);
                    // The chapter to go on from is not on this phone: another one plays only when it is chosen
                    if (book.optLong("missing") > saved.optLong("updated")) throw new IllegalArgumentException();
                    index = saved.optInt("track", 0);
                    position = saved.optLong("ms", 0);
                }
                if (index < 0 || index >= items.size()) throw new IllegalArgumentException();
                if (position < 0) position = 0;
                save();
                setSleep(null);
                player.setPlaybackSpeed(catalog.rate(id));
                return Futures.immediateFuture(new MediaSession.MediaItemsWithStartPosition(items, index, position));
            } catch (Exception error) {
                return Futures.immediateFailedFuture(new IllegalArgumentException("Book unavailable"));
            }
        }

        @Override public ListenableFuture<List<MediaItem>> onAddMediaItems(
            MediaSession session, MediaSession.ControllerInfo controller, List<MediaItem> mediaItems) {
            // Do not accept arbitrary URIs, cross-book queue insertion or unvalidated controller data.
            return Futures.immediateFailedFuture(new UnsupportedOperationException("Choose a book instead"));
        }
    }
}
