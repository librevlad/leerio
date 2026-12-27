package com.car;
import android.app.Activity; import android.content.ComponentName; import android.media.MediaMetadata; import android.media.browse.MediaBrowser;
import android.media.session.*; import android.os.*; import android.util.Log; import java.util.List;
/** What Android Auto does with an audio app: connects as an older browser, lists, plays what was tapped */
public class Car extends Activity {
  MediaBrowser b; MediaController c; int taps;
  void say(String s){ Log.i("FAKECAR", s); }
  @Override protected void onCreate(Bundle x){ super.onCreate(x);
    b=new MediaBrowser(this,new ComponentName("com.leerio.app","com.leerio.app.NativePlaybackService"),new MediaBrowser.ConnectionCallback(){
      public void onConnectionFailed(){ say("REFUSED"); }
      public void onConnectionSuspended(){ say("suspended"); }
      public void onConnected(){ say("connected root="+b.getRoot()); c=new MediaController(Car.this,b.getSessionToken()); list(b.getRoot()); }
    },null); say("connecting as "+getPackageName()); b.connect(); }
  void list(String id){ b.subscribe(id,new MediaBrowser.SubscriptionCallback(){
      public void onError(String p){ say("error "+p); }
      public void onChildrenLoaded(String p, List<MediaBrowser.MediaItem> l){ b.unsubscribe(p); taps++;
        for(MediaBrowser.MediaItem i:l) say("item ["+p+"] "+i.getMediaId()+" | "+i.getDescription().getTitle()+" | "+i.getDescription().getSubtitle()+" | "+i.getDescription().getDescription()+" | playable="+i.isPlayable()+" browsable="+i.isBrowsable());
        if(l.isEmpty()){ say("EMPTY "+p); return; }
        MediaBrowser.MediaItem i=l.get(0);
        say("tap "+(++taps)+" play "+i.getMediaId()); c.getTransportControls().playFromMediaId(i.getMediaId(),null); watch(0); } }); }
  void watch(final int n){ new Handler(Looper.getMainLooper()).postDelayed(()->{ PlaybackState s=c.getPlaybackState(); MediaMetadata m=c.getMetadata();
      say("state="+(s==null?null:s.getState()+" at "+s.getPosition()+" err="+s.getErrorMessage())+" title="+(m==null?null:m.getString(MediaMetadata.METADATA_KEY_TITLE)));
      if(n<7) watch(n+1); else { c.getTransportControls().pause(); say("done"); } },1500); }
  @Override protected void onDestroy(){ b.disconnect(); super.onDestroy(); }
}
