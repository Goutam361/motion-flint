/**
 * Quick Video Downloader Pro - ExtendScript Host
 * Directly imports into Project Bin without modifying the timeline.
 */

var QuickDownloaderHost = {
  // ExtendScript installations do not always expose a global JSON object.
  quote: function(value) {
    return '"' + String(value).replace(/["\\\x00-\x1f]/g, function(ch) {
      return "\\u" + ("0000" + ch.charCodeAt(0).toString(16)).slice(-4);
    }) + '"';
  },
  failure: function(message) {
    return '{"success":false,"error":' + this.quote(message) + '}';
  },
  getProjectPath: function() {
    if (app.project && app.project.path) {
      return app.project.path;
    }
    return "";
  },

  importAndInsertToTimeline: function(filePath, binName, insertTimeline) {
    try {
      if (!app.project) {
        return this.failure("Open a Premiere project to import this file.");
      }

      var fileObj = new File(filePath);
      if (!fileObj.exists) {
        return this.failure("File missing on disk: " + filePath);
      }

      var fileArray = [filePath];
      var suppressUI = true;

      // Find or create specified bin
      var targetBin = app.project.rootItem;
      if (binName && binName !== "") {
        var foundBin = null;
        for (var i = 0; i < app.project.rootItem.children.numItems; i++) {
          var item = app.project.rootItem.children[i];
          if (item && item.type === ProjectItemType.BIN && item.name === binName) {
            foundBin = item;
            break;
          }
        }
        if (!foundBin) {
          foundBin = app.project.rootItem.createBin(binName);
        }
        targetBin = foundBin;
      }

      // Import files into targetBin
      var importResult = app.project.importFiles(fileArray, suppressUI, targetBin, false);

      if (!importResult) return this.failure("Premiere could not import the saved file.");
      return '{"success":true,"fileName":' + this.quote(fileObj.name) +
        ',"bin":' + this.quote(targetBin.name) + ',"timeline":false}';
    } catch (err) {
      return this.failure(err.toString());
    }
  }
};
