package com.sun.agentfate;
import android.app.Activity;import android.os.Bundle;import android.webkit.*;
public class MainActivity extends Activity{
 private WebView w;
 protected void onCreate(Bundle b){super.onCreate(b);
  w=new WebView(this);WebSettings s=w.getSettings();
  s.setJavaScriptEnabled(true);s.setDomStorageEnabled(true);
  s.setAllowFileAccess(true);s.setAllowContentAccess(true);
  s.setAllowUniversalAccessFromFileURLs(true);
  s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
  w.setWebViewClient(new WebViewClient(){public boolean shouldOverrideUrlLoading(WebView v,WebResourceRequest r){return !r.getUrl().toString().startsWith("file:///android_asset/");}});
  w.loadUrl("file:///android_asset/index.html");setContentView(w);}
 public void onBackPressed(){if(w!=null&&w.canGoBack())w.goBack();else super.onBackPressed();}
}
