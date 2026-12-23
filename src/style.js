// style loader
(function() {
  var style = document.createElement('style');
  style.textContent = '.hidden{display:none!important}' +
    '.filtered-out{display:none}' +
    '.code-block{position:relative}' +
    '.copy-btn{position:absolute;top:4px;right:4px;z-index:10;opacity:0}' +
    'pre:hover .copy-btn,.code-block:hover .copy-btn{opacity:1}' +
    '.heading-anchor{opacity:0}' +
    'h1:hover .heading-anchor,h2:hover .heading-anchor,h3:hover .heading-anchor,' +
    'h4:hover .heading-anchor,h5:hover .heading-anchor,h6:hover .heading-anchor{opacity:1}' +
    '.repo-meta>span:empty,.release-item>span:empty{display:none}' +
    '.repo-image{max-width:100%;height:auto;display:block}' +
    '.repo-tree-layout>#file-tree{position:fixed;left:0;top:0;bottom:0;width:300px;max-width:86vw;height:100vh;height:100dvh;overflow:auto;overscroll-behavior:contain;z-index:1000;box-sizing:border-box;background:Canvas;color:CanvasText;transform:translateX(-105%);visibility:hidden;pointer-events:none}' +
    '.repo-tree-layout.tree-open>#file-tree{transform:translateX(0);visibility:visible;pointer-events:auto}' +
    '.file-tree-children.collapsed{display:none}';
  document.head.appendChild(style);
})();
